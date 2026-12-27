import { eq, inArray } from 'drizzle-orm';
import type { ActionItemResult, ListItemActionResult } from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { listItem, mediaItem, service } from '../db/schema.js';
import { IntegrationError, RadarrClient, SonarrClient } from '../integrations/index.js';
import { isDeletable } from '../media/subject.js';
import { getSettings } from '../settings.js';
import { logAction } from './log.js';

type MediaRow = typeof mediaItem.$inferSelect;
type ServiceRow = typeof service.$inferSelect;

export class DeletionCapError extends Error {
  readonly statusCode = 400;
}

const GB = 1024 ** 3;

export interface DeleteRequest {
  mediaItemIds: number[];
  /** List the deletion was started from (for the audit log); null for none. */
  listId: number | null;
  actor: string;
  addImportExclusion: boolean;
}

/**
 * The only code path that deletes media. Guarantees:
 * - Dry run (the default) never calls Sonarr/Radarr; it logs `dry_run_delete` instead.
 * - The per-run caps (count and GB) refuse the whole request when exceeded.
 * - Only items matched to exactly one Sonarr/Radarr item are deleted, via its API with
 *   deleteFiles=true; files are never touched directly.
 * - Before deleting, the arr item is fetched and its tmdb/tvdb id compared with the cache, so a
 *   stale or reused arr id can never delete the wrong title.
 * - Every attempt, successful or not, is written to action_log.
 */
export async function deleteMediaItems(db: Db, req: DeleteRequest): Promise<ListItemActionResult> {
  const settings = getSettings(db);
  const dryRun = settings['deletion.dryRun'];
  const ids = [...new Set(req.mediaItemIds)];
  const rows = ids.length
    ? db.select().from(mediaItem).where(inArray(mediaItem.id, ids)).all()
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));

  const maxItems = settings['deletion.maxItemsPerRun'];
  const maxBytes = settings['deletion.maxGbPerRun'] * GB;
  const totalBytes = rows.reduce((s, r) => s + (r.sizeBytes ?? 0), 0);
  if (ids.length > maxItems) {
    throw new DeletionCapError(
      `${ids.length} items selected, but at most ${maxItems} may be deleted per run (Settings → General)`,
    );
  }
  if (totalBytes > maxBytes) {
    throw new DeletionCapError(
      `${(totalBytes / GB).toFixed(1)} GB selected, but at most ${settings['deletion.maxGbPerRun']} GB may be deleted per run (Settings → General)`,
    );
  }

  const services = new Map(
    db
      .select()
      .from(service)
      .all()
      .map((s) => [s.id, s]),
  );
  const results: ActionItemResult[] = [];

  for (const id of ids) {
    const row = byId.get(id);
    if (!row) {
      results.push({ mediaItemId: id, title: `#${id}`, ok: false, message: 'Item not found' });
      continue;
    }
    const fail = (message: string, details: Record<string, unknown> = {}) => {
      logAction(db, {
        action: dryRun ? 'dry_run_delete' : 'delete',
        actor: req.actor,
        media: row,
        listId: req.listId,
        dryRun,
        success: false,
        details: { error: message, ...details },
      });
      results.push({ mediaItemId: id, title: row.title, ok: false, message });
    };

    const problem = validate(row, services);
    if (problem) {
      fail(problem);
      continue;
    }
    const svc = services.get(row.arrServiceId!)!;
    const isMovie = row.type === 'movie';
    const exclusionParam = isMovie ? 'addImportExclusion' : 'addImportListExclusion';
    const request = `DELETE ${svc.url}/api/v3/${isMovie ? 'movie' : 'series'}/${row.arrId}?deleteFiles=true&${exclusionParam}=${req.addImportExclusion}`;

    if (dryRun) {
      logAction(db, {
        action: 'dry_run_delete',
        actor: req.actor,
        media: row,
        listId: req.listId,
        dryRun: true,
        success: true,
        details: { service: svc.name, wouldRequest: request },
      });
      results.push({
        mediaItemId: id,
        title: row.title,
        ok: true,
        message: `Dry run: would delete through ${svc.name}`,
      });
      continue;
    }

    try {
      await verifyAndDelete(row, svc, req.addImportExclusion);
    } catch (err) {
      fail(
        err instanceof IntegrationError || err instanceof IdentityMismatchError
          ? err.message
          : `Unexpected error: ${(err as Error).message}`,
        {
          service: svc.name,
          request,
        },
      );
      continue;
    }

    const ts = new Date().toISOString();
    db.transaction((tx) => {
      logAction(tx, {
        action: 'delete',
        actor: req.actor,
        media: row,
        listId: req.listId,
        dryRun: false,
        success: true,
        details: { service: svc.name, request, addImportExclusion: req.addImportExclusion },
      });
      tx.update(listItem)
        .set({ status: 'deleted', updatedAt: ts })
        .where(eq(listItem.mediaItemId, row.id))
        .run();
      tx.update(mediaItem)
        .set({ removedAt: ts, facts: { ...row.facts, deletedAt: ts, deletedBy: req.actor } })
        .where(eq(mediaItem.id, row.id))
        .run();
    });
    results.push({
      mediaItemId: id,
      title: row.title,
      ok: true,
      message: `Deleted through ${svc.name}`,
    });
  }

  return {
    action: 'delete',
    dryRun,
    succeeded: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  };
}

function validate(row: MediaRow, services: Map<number, ServiceRow>): string | null {
  if (row.removedAt) return 'Item is no longer in the library';
  if (!isDeletable(row)) {
    return row.matchStatus === 'ambiguous'
      ? 'Several Sonarr/Radarr instances have this title; it cannot be deleted automatically'
      : 'Not matched to a Sonarr/Radarr item, so it cannot be deleted';
  }
  const svc = services.get(row.arrServiceId!);
  if (!svc) return 'Its Sonarr/Radarr service no longer exists';
  if (!svc.enabled) return `${svc.name} is disabled`;
  const expected = row.type === 'movie' ? 'radarr' : 'sonarr';
  if (svc.type !== expected)
    return `${svc.name} is not a ${expected === 'radarr' ? 'Radarr' : 'Sonarr'} service`;
  return null;
}

class IdentityMismatchError extends Error {}

async function verifyAndDelete(row: MediaRow, svc: ServiceRow, addImportExclusion: boolean) {
  const conn = { url: svc.url, apiKey: svc.apiKey };
  if (row.type === 'movie') {
    const client = new RadarrClient(conn);
    const current = await client.getMovie(row.arrId!);
    if (row.tmdbId !== null && current.tmdbId !== row.tmdbId) {
      throw new IdentityMismatchError(
        `Radarr movie ${row.arrId} is now "${current.title}" (tmdb ${current.tmdbId}), not tmdb ${row.tmdbId}; run a sync first`,
      );
    }
    await client.deleteMovie(row.arrId!, { addImportExclusion });
  } else {
    const client = new SonarrClient(conn);
    const current = await client.getSeriesById(row.arrId!);
    if (row.tvdbId !== null && current.tvdbId !== row.tvdbId) {
      throw new IdentityMismatchError(
        `Sonarr series ${row.arrId} is now "${current.title}" (tvdb ${current.tvdbId}), not tvdb ${row.tvdbId}; run a sync first`,
      );
    }
    await client.deleteSeries(row.arrId!, { addImportListExclusion: addImportExclusion });
  }
}

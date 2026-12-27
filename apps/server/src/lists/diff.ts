import type { ListItemStatus } from '@evictarr/shared';

const DAY_MS = 86_400_000;

export interface ExistingListItem {
  id: number;
  mediaItemId: number;
  status: ListItemStatus;
}

export interface DiffInput {
  /** Media items (in scope) that match the rules now. */
  matching: Set<number>;
  existing: ExistingListItem[];
  /** Media items with an active (unexpired) whitelist entry for this list or globally. */
  excluded: Set<number>;
  /** Media items that no longer exist in any source. */
  gone: Set<number>;
  sticky: boolean;
  deleteAfterDays: number;
  now: Date;
}

export interface DiffResult {
  insert: {
    mediaItemId: number;
    status: ListItemStatus;
    addedAt: string;
    deleteAt: string | null;
  }[];
  update: { id: number; status: ListItemStatus; addedAt?: string; deleteAt?: string | null }[];
}

/**
 * Work out how a list's items change after an evaluation. Pure, so every case is unit-tested.
 *
 * - New match: added as active with a fresh timer (whitelisted instead, if excluded).
 * - Active item that stops matching: removed, unless the list is sticky.
 * - Removed item that matches again: active again with a fresh timer.
 * - Whitelisted item whose whitelist expired or was lifted: treated like a new match / non-match.
 * - Item that vanished from every source: removed.
 * - Deleted items are final and never change.
 */
export function diffListItems(input: DiffInput): DiffResult {
  const { matching, excluded, gone, sticky, now } = input;
  const addedAt = now.toISOString();
  const deleteAt = new Date(now.getTime() + input.deleteAfterDays * DAY_MS).toISOString();
  const fresh = { status: 'active' as const, addedAt, deleteAt };

  const result: DiffResult = { insert: [], update: [] };
  const seen = new Set<number>();

  for (const e of input.existing) {
    seen.add(e.mediaItemId);
    const m = e.mediaItemId;
    const set = (status: ListItemStatus, timer = false) => {
      if (status !== e.status || timer)
        result.update.push({ id: e.id, status, ...(timer ? { addedAt, deleteAt } : {}) });
    };

    if (e.status === 'deleted') continue;
    if (gone.has(m)) {
      set('removed');
    } else if (excluded.has(m)) {
      set('whitelisted');
    } else if (e.status === 'whitelisted' || e.status === 'removed') {
      if (matching.has(m)) result.update.push({ id: e.id, ...fresh });
      else set('removed');
    } else if (e.status === 'active') {
      if (!matching.has(m) && !sticky) set('removed');
    }
  }

  for (const m of matching) {
    if (seen.has(m) || gone.has(m)) continue;
    result.insert.push(
      excluded.has(m)
        ? { mediaItemId: m, status: 'whitelisted', addedAt, deleteAt: null }
        : { mediaItemId: m, ...fresh },
    );
  }
  return result;
}

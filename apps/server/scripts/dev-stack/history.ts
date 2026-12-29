/**
 * Backdated watch history for the dev stack, from the `plays` in catalogue.ts.
 *
 * - Plex keeps view state only for its own (admin) account: plays without a `user` are scrobbled
 *   through the API, then their timestamps are moved back with Plex's bundled SQLite while Plex
 *   is stopped (the API can only mark something watched "now").
 * - Tautulli only records plays it sees live, so every play is written into its database
 *   (session_history + _metadata + _media_info, which share ids) while Tautulli is stopped.
 *
 * Safe to re-run: seeded Tautulli rows are replaced and Plex view counts are set, not added to.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { episodeKey, movieFolder, movies, series, seriesFolder, type Play } from './catalogue.js';
import { compose, dataDir, plex, tautulli, waitFor } from './stack.js';

const PLEX_DB =
  '/config/Library/Application Support/Plex Media Server/Plug-in Support/Databases/com.plexapp.plugins.library.db';
const PLEX_IMAGE = 'lscr.io/linuxserver/plex:latest';
const SEED_PLAYER = 'Evictarr seed';
const EXTRA_USERS = { alice: 90001, bob: 90002 } as const;

type PlexItem = {
  ratingKey: string;
  parentRatingKey?: string;
  grandparentRatingKey?: string;
  guid: string;
  viewCount?: number;
  parentGuid?: string;
  grandparentGuid?: string;
  title: string;
  grandparentTitle?: string;
  index?: number;
  parentIndex?: number;
  year?: number;
  duration?: number;
  librarySectionID?: number;
  Media?: { Part?: { file: string }[] }[];
};

/** A play resolved to the Plex item it belongs to. */
type Resolved = {
  item: PlexItem;
  sectionId: number;
  type: 'movie' | 'episode';
  play: Play;
  at: number;
};

async function plexItemsByFile(): Promise<Map<string, { item: PlexItem; sectionId: number }>> {
  const byFile = new Map<string, { item: PlexItem; sectionId: number }>();
  const sections = await plex<{ MediaContainer: { Directory?: { key: string; type: string }[] } }>(
    '/library/sections',
  );
  for (const s of sections.MediaContainer.Directory ?? []) {
    const type = s.type === 'show' ? '&type=4' : '';
    const all = await plex<{ MediaContainer: { Metadata?: PlexItem[] } }>(
      `/library/sections/${s.key}/all?includeGuids=1${type}`,
    );
    for (const item of all.MediaContainer.Metadata ?? []) {
      for (const part of item.Media?.flatMap((m) => m.Part ?? []) ?? []) {
        byFile.set(part.file, { item, sectionId: Number(s.key) });
      }
    }
  }
  return byFile;
}

function resolvePlays(byFile: Awaited<ReturnType<typeof plexItemsByFile>>): Resolved[] {
  const now = Math.floor(Date.now() / 1000);
  const out: Resolved[] = [];
  const find = (file: string) => {
    const hit = byFile.get(file);
    if (!hit) throw new Error(`history: no Plex item for ${file}`);
    return hit;
  };
  for (const m of movies) {
    if (!m.plays?.length) continue;
    const folder = movieFolder(m);
    const hit = find(`/data/media/${m.root}/${folder}/${folder}.mkv`);
    for (const play of m.plays)
      out.push({ ...hit, type: 'movie', play, at: now - play.daysAgo * 86400 });
  }
  for (const s of series) {
    for (const [key, plays] of Object.entries(s.plays ?? {})) {
      const season = Number(key.slice(1, 3));
      const file = `/data/media/${s.root}/${seriesFolder(s)}/Season ${String(season).padStart(2, '0')}/${s.title} (${s.year}) - ${key}.mkv`;
      const hit = find(file);
      if (episodeKey(hit.item.parentIndex ?? 0, hit.item.index ?? 0) !== key)
        throw new Error(`history: Plex parsed ${file} as another episode`);
      for (const play of plays)
        out.push({ ...hit, type: 'episode', play, at: now - play.daysAgo * 86400 });
    }
  }
  return out;
}

// ---------------------------------------------------------------- Plex

async function seedPlex(plays: Resolved[], byFile: Awaited<ReturnType<typeof plexItemsByFile>>) {
  const admin = plays.filter((p) => !p.play.user).sort((a, b) => a.at - b.at);
  // Views the catalogue does not have (marked watched by hand while testing) are undone.
  const played = new Set(admin.map((p) => p.item.guid));
  for (const { item } of byFile.values()) {
    if ((item.viewCount ?? 0) > 0 && !played.has(item.guid)) {
      await plex(`/:/unscrobble?identifier=com.plexapp.plugins.library&key=${item.ratingKey}`);
    }
  }
  for (const p of admin) {
    await plex(`/:/scrobble?identifier=com.plexapp.plugins.library&key=${p.item.ratingKey}`);
  }
  // Each scrobble added one metadata_item_views row and set last_viewed_at to now. Earlier seed
  // runs scrobbled too, so keep the first N view rows per item, drop the rest and set the count.
  const sql = ['BEGIN;'];
  const byGuid = new Map<string, Resolved[]>();
  for (const p of admin) byGuid.set(p.item.guid, [...(byGuid.get(p.item.guid) ?? []), p]);
  for (const [guid, rows] of byGuid) {
    const q = `'${guid.replaceAll("'", "''")}'`;
    sql.push(
      `UPDATE metadata_item_settings SET view_count = ${rows.length}, last_viewed_at = ${rows.at(-1)!.at} WHERE guid = ${q};`,
      `DELETE FROM metadata_item_views WHERE guid = ${q} AND id NOT IN (SELECT id FROM metadata_item_views WHERE guid = ${q} ORDER BY id LIMIT ${rows.length});`,
    );
    rows.forEach((p, i) => {
      sql.push(
        `UPDATE metadata_item_views SET viewed_at = ${p.at} WHERE id = (SELECT id FROM metadata_item_views WHERE guid = ${q} ORDER BY id LIMIT 1 OFFSET ${i});`,
      );
    });
  }
  // An episode scrobble also bumps its season and show (count +1, last viewed now).
  const parents = new Map<string, Resolved[]>();
  for (const p of admin) {
    for (const g of [p.item.parentGuid, p.item.grandparentGuid]) {
      if (g) parents.set(g, [...(parents.get(g) ?? []), p]);
    }
  }
  for (const [guid, rows] of parents) {
    sql.push(
      `UPDATE metadata_item_settings SET view_count = ${rows.length}, last_viewed_at = ${Math.max(...rows.map((p) => p.at))} WHERE guid = '${guid.replaceAll("'", "''")}';`,
    );
  }
  sql.push('COMMIT;');
  compose('stop', 'plex');
  try {
    // Plain `docker run`: `docker compose run --entrypoint` splits the path at its space.
    execFileSync('docker', [
      'run', '--rm', '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
      '-v', `${join(dataDir, 'plex')}:/config`, '--entrypoint', '/usr/lib/plexmediaserver/Plex SQLite',
      PLEX_IMAGE, PLEX_DB, sql.join('\n'),
    ], { stdio: 'inherit' }); // prettier-ignore
  } finally {
    compose('start', 'plex');
  }
  // Plex takes a few seconds to answer again; later steps (and a sync right after) need it.
  await waitFor(
    'plex after the history update',
    async () => (await plex('/library/sections'), true),
  );
  console.log(`[seed] plex: ${admin.length} admin plays backdated`);
}

// ---------------------------------------------------------------- Tautulli

function seedTautulli(plays: Resolved[]) {
  compose('stop', 'tautulli');
  try {
    const db = new Database(join(dataDir, 'tautulli', 'tautulli.db'));
    const admin = db.prepare('SELECT user_id, username FROM users WHERE is_admin = 1').get() as
      { user_id: number; username: string } | undefined;
    if (!admin) throw new Error('history: Tautulli has no admin user yet (is Plex claimed?)');
    const addUser = db.prepare(
      'INSERT OR IGNORE INTO users (user_id, username, friendly_name, is_active) VALUES (?, ?, ?, 1)',
    );
    for (const [name, id] of Object.entries(EXTRA_USERS)) addUser.run(id, name, name);

    // Replace the plays of earlier seed runs (the three tables share ids).
    const old = `SELECT id FROM session_history WHERE player = '${SEED_PLAYER}'`;
    const clear = ['session_history_media_info', 'session_history_metadata', 'session_history'].map(
      (t) => db.prepare(`DELETE FROM ${t} WHERE id IN (${old})`),
    );

    const history = db.prepare(`INSERT INTO session_history
      (started, stopped, rating_key, parent_rating_key, grandparent_rating_key, user_id, user,
       ip_address, player, product, platform, media_type, section_id, transcode_decision, view_offset)
      VALUES (?, ?, ?, ?, ?, ?, ?, '127.0.0.1', '${SEED_PLAYER}', 'Plex Web', 'Chrome', ?, ?, 'direct play', ?)`);
    const reference = db.prepare('UPDATE session_history SET reference_id = id WHERE id = ?');
    const metadata = db.prepare(`INSERT INTO session_history_metadata
      (id, rating_key, parent_rating_key, grandparent_rating_key, title, grandparent_title, full_title,
       media_index, parent_media_index, media_type, year, guid, duration)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const mediaInfo = db.prepare(`INSERT INTO session_history_media_info
      (id, rating_key, video_decision, audio_decision, transcode_decision, duration, container, video_codec, audio_codec)
      VALUES (?, ?, 'direct play', 'direct play', 'direct play', ?, 'mkv', 'h264', 'aac')`);

    db.transaction(() => {
      for (const stmt of clear) stmt.run();
      for (const p of plays) {
        const user = p.play.user
          ? { id: EXTRA_USERS[p.play.user as keyof typeof EXTRA_USERS], name: p.play.user }
          : { id: admin.user_id, name: admin.username };
        if (user.id === undefined) throw new Error(`history: unknown user ${p.play.user}`);
        const durationMs = p.item.duration ?? 0;
        const i = p.item;
        const { lastInsertRowid: id } = history.run(
          p.at, p.at + Math.round(durationMs / 1000), i.ratingKey, i.parentRatingKey ?? null,
          i.grandparentRatingKey ?? null, user.id, user.name, p.type, p.sectionId, durationMs,
        ); // prettier-ignore
        reference.run(id);
        const full = p.type === 'episode' ? `${i.grandparentTitle} - ${i.title}` : i.title;
        metadata.run(
          id, i.ratingKey, i.parentRatingKey ?? null, i.grandparentRatingKey ?? null, i.title,
          i.grandparentTitle ?? '', full, i.index ?? null, i.parentIndex ?? null, p.type,
          i.year ?? null, i.guid, durationMs,
        ); // prettier-ignore
        mediaInfo.run(id, i.ratingKey, durationMs);
      }
    })();
    db.close();
    // Tautulli caches per-library play counts; drop the cache so they are recomputed.
    const cache = join(dataDir, 'tautulli', 'cache');
    if (existsSync(cache)) {
      for (const f of readdirSync(cache)) if (f.startsWith('media_info')) rmSync(join(cache, f));
    }
  } finally {
    compose('start', 'tautulli');
  }
  console.log(`[seed] tautulli: ${plays.length} plays written`);
}

export async function seedHistory() {
  const byFile = await plexItemsByFile();
  const plays = resolvePlays(byFile);
  seedTautulli(plays);
  await waitFor('tautulli after the history update', async () => (await tautulli('arnold'), true));
  await seedPlex(plays, byFile);
}

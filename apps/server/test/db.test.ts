import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { actionLog, setting } from '../src/db/schema.js';
import { seedSettings } from '../src/db/client.js';
import { createTestContext } from './helpers.js';

describe('database', () => {
  it('seeds safe default settings (dry run on)', () => {
    const { db } = createTestContext();
    const dry = db.select().from(setting).where(eq(setting.key, 'deletion.dryRun')).get();
    expect(dry?.value).toBe(true);
  });

  it('does not overwrite existing settings when seeding again', () => {
    const { db } = createTestContext();
    db.update(setting).set({ value: 12 }).where(eq(setting.key, 'sync.intervalHours')).run();
    seedSettings(db);
    const row = db.select().from(setting).where(eq(setting.key, 'sync.intervalHours')).get();
    expect(row?.value).toBe(12);
  });

  it('makes action_log append-only', () => {
    const { db } = createTestContext();
    const row = db
      .insert(actionLog)
      .values({
        action: 'dry_run_delete',
        actor: 'test',
        title: 'Movie',
        dryRun: true,
        success: true,
      })
      .returning()
      .get();
    expect(() =>
      db.update(actionLog).set({ title: 'x' }).where(eq(actionLog.id, row.id)).run(),
    ).toThrow(/immutable/);
    expect(() => db.delete(actionLog).where(eq(actionLog.id, row.id)).run()).toThrow(/immutable/);
  });
});

describe('migrations', () => {
  it('never drop tables (a rebuild in a migration transaction cascades and deletes rows)', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const dir = resolve(import.meta.dirname, '../drizzle');
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql'))) {
      expect(readFileSync(resolve(dir, file), 'utf8'), file).not.toMatch(/DROP TABLE/i);
    }
  });
});

describe('auto-delete migration', () => {
  it('turns autoDelete off on lists saved before the job existed', async () => {
    const { mkdtempSync, cpSync, readFileSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join, resolve } = await import('node:path');
    const Database = (await import('better-sqlite3')).default;
    const { openDb } = await import('../src/db/client.js');
    // Migrate a database up to 0002, add a list with autoDelete on, then run the rest.
    const src = resolve(import.meta.dirname, '../drizzle');
    const dir = mkdtempSync(join(tmpdir(), 'evictarr-mig-'));
    cpSync(src, dir, { recursive: true });
    const journalPath = join(dir, 'meta/_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
    const upTo = journal.entries.findIndex((e: { tag: string }) => e.tag.startsWith('0003'));
    writeFileSync(
      journalPath,
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, upTo) }),
    );
    const path = join(dir, 'test.db');
    openDb(path, dir).$client.close();
    const raw = new Database(path);
    raw
      .prepare(
        `INSERT INTO list (name, media_type, rules, action_config) VALUES ('Old', 'movie', '{}', ?)`,
      )
      .run(JSON.stringify({ autoDelete: true, deleteAfterDays: 0, stickyItems: true }));
    raw.close();
    const db = openDb(path, src);
    const row = db.$client.prepare('SELECT action_config FROM list').get() as {
      action_config: string;
    };
    expect(JSON.parse(row.action_config)).toEqual({
      autoDelete: false,
      deleteAfterDays: 0,
      stickyItems: true,
    });
  });
});

describe('disk snapshot migration', () => {
  it('clears the rc.1 snapshots, which used per-path keys', async () => {
    const { mkdtempSync, cpSync, readFileSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join, resolve } = await import('node:path');
    const Database = (await import('better-sqlite3')).default;
    const { openDb } = await import('../src/db/client.js');
    // Migrate up to 0007, add an rc.1 row, then run the rest.
    const src = resolve(import.meta.dirname, '../drizzle');
    const dir = mkdtempSync(join(tmpdir(), 'evictarr-mig-'));
    cpSync(src, dir, { recursive: true });
    const journalPath = join(dir, 'meta/_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
    const upTo = journal.entries.findIndex((e: { tag: string }) => e.tag.startsWith('0008'));
    writeFileSync(
      journalPath,
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, upTo) }),
    );
    const path = join(dir, 'test.db');
    openDb(path, dir).$client.close();
    const raw = new Database(path);
    raw
      .prepare(
        `INSERT INTO disk_snapshot (taken_at, disk_key, path, total_bytes, free_bytes)
         VALUES ('2027-01-01T00:00:00.000Z', '/data|8', '/data', 8, 2)`,
      )
      .run();
    raw.close();
    const db = openDb(path, src);
    expect(db.$client.prepare('SELECT count(*) AS n FROM disk_snapshot').get()).toEqual({ n: 0 });
  });
});

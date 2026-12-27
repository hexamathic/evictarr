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

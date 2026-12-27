import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { defaultSettings } from '@evictarr/shared';
import * as schema from './schema.js';

export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };
/** A database or an open transaction: both support the same query builders. */
export type DbOrTx = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

export function openDb(path: string, migrationsDir: string): Db {
  const sqlite = new Database(path);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: migrationsDir });
  seedSettings(db);
  return db;
}

/** Insert default settings that are missing. Never overwrites user values. */
export function seedSettings(db: Db): void {
  const rows = Object.entries(defaultSettings).map(([key, value]) => ({ key, value }));
  db.insert(schema.setting).values(rows).onConflictDoNothing().run();
}

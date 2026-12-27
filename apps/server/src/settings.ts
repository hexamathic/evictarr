import { eq } from 'drizzle-orm';
import { Settings, type SettingKey } from '@evictarr/shared';
import type { Db } from './db/client.js';
import { setting } from './db/schema.js';

/** All settings, falling back to defaults for anything missing or invalid. */
export function getSettings(db: Db): Settings {
  const rows = db.select().from(setting).all();
  const raw = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const parsed = Settings.safeParse(raw);
  if (parsed.success) return parsed.data;
  // Drop invalid values individually so one bad row cannot reset everything.
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const field = Settings.shape[k as SettingKey];
    if (field && field.safeParse(v).success) clean[k] = v;
  }
  return Settings.parse(clean);
}

export function setSettings(db: Db, values: Partial<Settings>): Settings {
  const ts = new Date().toISOString();
  db.transaction((tx) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) continue;
      tx.insert(setting)
        .values({ key, value, updatedAt: ts })
        .onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: ts } })
        .run();
    }
  });
  return getSettings(db);
}

export function getSetting<K extends SettingKey>(db: Db, key: K): Settings[K] {
  const row = db.select().from(setting).where(eq(setting.key, key)).get();
  const parsed = Settings.shape[key].safeParse(row?.value);
  return (parsed.success ? parsed.data : Settings.shape[key].parse(undefined)) as Settings[K];
}

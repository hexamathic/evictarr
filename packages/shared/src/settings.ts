import { z } from 'zod';

/** All settings with their defaults. Safety defaults: dry run ON. */
export const Settings = z.object({
  'deletion.dryRun': z.boolean().default(true),
  'deletion.maxItemsPerRun': z.number().int().min(0).default(10),
  'deletion.maxGbPerRun': z.number().min(0).default(100),
  'sync.intervalHours': z.number().int().min(1).max(168).default(6),
});
export type Settings = z.infer<typeof Settings>;
export type SettingKey = keyof Settings;

export const defaultSettings: Settings = Settings.parse({});

/** Settings that may be changed through the API in the current phase. */
export const SettingsUpdate = Settings.pick({ 'sync.intervalHours': true }).partial();
export type SettingsUpdate = z.infer<typeof SettingsUpdate>;

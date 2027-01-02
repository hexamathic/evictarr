import { z } from 'zod';

/** Setting value schemas, without defaults (see SettingsUpdate). */
const settingFields = {
  /** Log what would be deleted instead of deleting. ON by default. */
  'deletion.dryRun': z.boolean(),
  /** Deletions per run are capped by count and by size. Both must be at least 1. */
  'deletion.maxItemsPerRun': z.number().int().min(1).max(1000),
  'deletion.maxGbPerRun': z.number().min(1).max(100_000),
  'sync.intervalHours': z.number().int().min(1).max(168),
  /** Disk keys (DiskDto.key) shown in the sidebar widget; none = the media disks. */
  'disks.pinned': z.array(z.string().min(1).max(200)).max(50),
};

export const defaultSettings = {
  'deletion.dryRun': true,
  'deletion.maxItemsPerRun': 10,
  'deletion.maxGbPerRun': 100,
  'sync.intervalHours': 6,
  'disks.pinned': [] as string[],
} as const satisfies { [K in keyof typeof settingFields]: z.infer<(typeof settingFields)[K]> };

/** All settings with their defaults. Safety defaults: dry run ON. */
export const Settings = z.object({
  'deletion.dryRun': settingFields['deletion.dryRun'].default(defaultSettings['deletion.dryRun']),
  'deletion.maxItemsPerRun': settingFields['deletion.maxItemsPerRun'].default(
    defaultSettings['deletion.maxItemsPerRun'],
  ),
  'deletion.maxGbPerRun': settingFields['deletion.maxGbPerRun'].default(
    defaultSettings['deletion.maxGbPerRun'],
  ),
  'sync.intervalHours': settingFields['sync.intervalHours'].default(
    defaultSettings['sync.intervalHours'],
  ),
  'disks.pinned': settingFields['disks.pinned'].default(() => [...defaultSettings['disks.pinned']]),
});
export type Settings = z.infer<typeof Settings>;
export type SettingKey = keyof Settings;

/** Typed by the user to turn dry run off; the server requires it too. */
export const DRY_RUN_OFF_PHRASE = 'delete for real';

/**
 * A partial update. Built from the fields without defaults on purpose: zod 4 fills defaults in
 * `.partial()`, which would silently reset dry run and the caps whenever any setting is saved.
 */
export const SettingsUpdate = z.object(settingFields).partial().strict();
export type SettingsUpdate = z.infer<typeof SettingsUpdate>;

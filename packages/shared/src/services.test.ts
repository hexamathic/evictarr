import { describe, expect, it } from 'vitest';
import { ServiceInput, maskSecret } from './services.js';
import { defaultSettings } from './settings.js';

describe('maskSecret', () => {
  it('keeps only the last four characters', () => {
    expect(maskSecret('abcdef123456')).toBe('••••3456');
    expect(maskSecret('')).toBe('');
  });
});

describe('ServiceInput', () => {
  it('rejects non-http URLs', () => {
    const r = ServiceInput.safeParse({ type: 'sonarr', name: 'x', url: 'ftp://x', apiKey: 'k' });
    expect(r.success).toBe(false);
  });
  it('defaults enabled to true', () => {
    const r = ServiceInput.parse({
      type: 'plex',
      name: 'Plex',
      url: 'http://plex:32400',
      apiKey: 't',
    });
    expect(r.enabled).toBe(true);
  });
});

describe('defaultSettings', () => {
  it('has dry run on by default', () => {
    expect(defaultSettings['deletion.dryRun']).toBe(true);
  });
});

describe('SettingsUpdate', () => {
  it('only contains the keys that were sent (no defaults filled in)', async () => {
    const { SettingsUpdate } = await import('./settings.js');
    expect(SettingsUpdate.parse({ 'sync.intervalHours': 12 })).toEqual({
      'sync.intervalHours': 12,
    });
  });
  it('rejects unknown keys and out-of-range caps', async () => {
    const { SettingsUpdate } = await import('./settings.js');
    expect(SettingsUpdate.safeParse({ nope: 1 }).success).toBe(false);
    expect(SettingsUpdate.safeParse({ 'deletion.maxItemsPerRun': 0 }).success).toBe(false);
  });
});

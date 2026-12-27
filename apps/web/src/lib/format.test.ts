import { describe, expect, it } from 'vitest';
import { formatBytes, formatRelative } from './format';

describe('formatBytes', () => {
  it('formats sizes', () => {
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 ** 3)).toBe('5.0 GB');
  });
});

describe('formatRelative', () => {
  it('handles never and past dates', () => {
    const now = Date.parse('2026-01-31T00:00:00Z');
    expect(formatRelative(null, now)).toBe('Never');
    expect(formatRelative('2026-01-21T00:00:00Z', now)).toMatch(/10 days ago/);
  });
});

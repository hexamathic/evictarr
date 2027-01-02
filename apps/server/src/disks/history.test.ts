import { describe, expect, it } from 'vitest';
import { rowsToPrune, type SnapshotRow } from './history.js';

const now = new Date('2027-03-01T12:00:00.000Z');
let nextId = 1;
const row = (diskKey: string, takenAt: string): SnapshotRow => ({ id: nextId++, diskKey, takenAt });
/** Hourly rows for a disk on a UTC day, at the given hours. */
const day = (diskKey: string, date: string, hours: number[]) =>
  hours.map((h) => row(diskKey, `${date}T${String(h).padStart(2, '0')}:00:00.000Z`));

describe('rowsToPrune', () => {
  it.each<[string, () => { rows: SnapshotRow[]; pruned: (rows: SnapshotRow[]) => number[] }]>([
    ['nothing stored', () => ({ rows: [], pruned: () => [] })],
    [
      'hourly rows within 30 days are all kept',
      () => ({
        rows: [...day('a', '2027-02-27', [0, 1, 2, 23]), ...day('a', '2027-01-31', [13, 14])],
        pruned: () => [],
      }),
    ],
    [
      'older rows are thinned to the last one of each UTC day',
      () => {
        const rows = [...day('a', '2027-01-10', [0, 5, 23]), ...day('a', '2027-01-11', [1, 2])];
        return { rows, pruned: (r) => [r[0]!.id, r[1]!.id, r[3]!.id] };
      },
    ],
    [
      'an already thinned day keeps its one row',
      () => ({ rows: day('a', '2026-06-01', [23]), pruned: () => [] }),
    ],
    [
      'disks are thinned independently',
      () => {
        const rows = [...day('a', '2027-01-10', [1, 2]), ...day('b', '2027-01-10', [1, 2])];
        return { rows, pruned: (r) => [r[0]!.id, r[2]!.id] };
      },
    ],
    [
      'a day straddling the 30-day cutoff: only its older part is thinned',
      () => {
        // Cutoff is 2027-01-30T12:00Z.
        const rows = day('a', '2027-01-30', [9, 10, 11, 12, 13]);
        return { rows, pruned: (r) => [r[0]!.id, r[1]!.id] };
      },
    ],
    [
      'input order does not matter',
      () => {
        const rows = day('a', '2027-01-10', [23, 5, 0]);
        return { rows, pruned: (r) => [r[1]!.id, r[2]!.id] };
      },
    ],
  ])('%s', (_name, make) => {
    const { rows, pruned } = make();
    expect(rowsToPrune(rows, now).sort((a, b) => a - b)).toEqual(
      pruned(rows).sort((a, b) => a - b),
    );
  });
});

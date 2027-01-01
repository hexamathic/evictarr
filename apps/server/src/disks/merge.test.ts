import { describe, expect, it } from 'vitest';
import type { DiskDto } from '@evictarr/shared';
import {
  mergeDisks,
  mountFor,
  normalisePath,
  sameDisk,
  type DiskGrouping,
  type DiskService,
  type ServiceDisks,
} from './merge.js';

const GiB = 1024 ** 3;
const GB = 1000 ** 3;
const TB = 1000 ** 4;
const sonarr: DiskService = { id: 1, name: 'Sonarr', type: 'sonarr' };
const radarr: DiskService = { id: 2, name: 'Radarr', type: 'radarr' };

describe('normalisePath', () => {
  it.each([
    ['/data', '/data'],
    ['/data/', '/data'],
    ['/data//', '/data'],
    ['/', '/'],
    ['C:\\', 'C:\\'],
    ['C:', 'C:\\'],
    ['D:\\Media\\', 'D:\\Media'],
    ['  /mnt/x  ', '/mnt/x'],
  ])('%s → %s', (path, expected) => expect(normalisePath(path)).toBe(expected));
});

describe('mountFor', () => {
  it.each<[string, string, string[], string | null]>([
    ['exact mount', '/data', ['/data'], '/data'],
    ['inside', '/data/tv', ['/', '/data'], '/data'],
    ['segment boundary', '/database/tv', ['/', '/data'], '/'],
    ['no root mount', '/database/tv', ['/data'], null],
    ['longest prefix wins', '/data/media/tv', ['/data', '/data/media'], '/data/media'],
    ['windows drive', 'D:\\Media\\TV', ['C:\\', 'D:\\'], 'D:\\'],
    ['windows folder mount', 'D:\\Media\\TV', ['D:\\', 'D:\\Media'], 'D:\\Media'],
    ['windows boundary', 'D:\\Mediafiles', ['D:\\Media'], null],
  ])('%s', (_name, path, mounts, expected) => expect(mountFor(path, mounts)).toBe(expected));
});

type Mount = ServiceDisks['diskSpace'][number];
type Folder = ServiceDisks['rootFolders'][number];
const mount = (path: string, total: number, free: number, label?: string | null): Mount => ({
  path,
  label,
  totalSpace: total,
  freeSpace: free,
});
/** A Radarr root folder: free space only. */
const rf = (path: string, free: number | null): Folder => ({ path, freeSpace: free });
/** A Sonarr root folder: free and total. */
const srf = (path: string, free: number | null, total: number | null): Folder => ({
  path,
  freeSpace: free,
  totalSpace: total,
});
const input = (service: DiskService, diskSpace: Mount[], rootFolders: Folder[] = []) => ({
  service,
  diskSpace,
  rootFolders,
});

/** Container mounts on one small system disk, as every instance reports them. */
const system = (free: number) => [
  mount('/', 915 * GB, free),
  mount('/config', 915 * GB, free),
  mount('/downloads', 915 * GB, free),
];

describe('sameDisk', () => {
  it.each<[string, number, number, number, number, boolean]>([
    ['identical', 100 * GB, 50 * GB, 100 * GB, 50 * GB, true],
    ['free within 1 GiB on a small disk', 50 * GB, 20 * GB, 50 * GB, 20 * GB + 0.9 * GiB, true],
    ['free 1.1 GiB apart on a small disk', 50 * GB, 20 * GB, 50 * GB, 20 * GB + 1.1 * GiB, false],
    ['free within 0.1% on a big disk', 5 * TB, 2 * TB, 5 * TB, 2 * TB + 4.5 * GB, true],
    ['free over 0.1% apart on a big disk', 5 * TB, 2 * TB, 5 * TB, 2 * TB + 5.5 * GB, false],
    [
      'free within the 10 GiB cap on a huge disk',
      45 * TB,
      2 * TB,
      45 * TB,
      2 * TB + 10 * GiB,
      true,
    ],
    ['free over the 10 GiB cap on a huge disk', 45 * TB, 2 * TB, 45 * TB, 2 * TB + 11 * GiB, false],
    ['different totals', 10 * TB, 2 * TB, 10 * TB + 1, 2 * TB, false],
  ])('%s', (_name, ta, fa, tb, fb, expected) =>
    expect(sameDisk({ total: ta, free: fa }, { total: tb, free: fb })).toBe(expected),
  );
});

describe('mergeDisks', () => {
  it('the setup that rc.1 got wrong: two NAS volumes and a system disk', () => {
    // Sonarr's /diskspace has no media mount (its mount lookup returns / for the shares), but its
    // root folders carry their own free and total. Radarr sees the shares as /movies and
    // /movies-flash; its root folders have free space only.
    const sonarrIn = input(sonarr, system(456 * GB), [
      srf('/tv', 2.6 * TB, 45 * TB),
      srf('/tv-flash', 1021 * GB, 9.9 * TB),
    ]);
    const radarrIn = input(
      radarr,
      [
        ...system(455.5 * GB),
        mount('/movies', 45 * TB, 2.59 * TB),
        mount('/movies-flash', 9.9 * TB, 1020 * GB),
      ],
      [rf('/movies/', 2.59 * TB), rf('/movies-flash', 1020 * GB)],
    );
    const { disks, unplacedRootFolders } = mergeDisks([sonarrIn, radarrIn]);
    expect(unplacedRootFolders).toEqual([]);
    expect(disks).toEqual([
      {
        key: `disk:${45 * TB}`,
        name: '/movies',
        label: null,
        paths: ['/movies'],
        totalBytes: 45 * TB,
        freeBytes: 2.59 * TB,
        usedBytes: 45 * TB - 2.59 * TB,
        isMedia: true,
        pinned: false,
        rootFolders: ['/movies', '/tv'],
        services: [sonarr, radarr],
      },
      expect.objectContaining({
        key: `disk:${9.9 * TB}`,
        name: '/movies-flash',
        paths: ['/movies-flash'],
        rootFolders: ['/movies-flash', '/tv-flash'],
        isMedia: true,
        services: [sonarr, radarr],
      }),
      expect.objectContaining({
        key: `disk:${915 * GB}`,
        name: '/',
        paths: ['/', '/config', '/downloads'],
        freeBytes: 455.5 * GB,
        isMedia: false,
        rootFolders: [],
        services: [sonarr, radarr],
      }),
    ]);
  });

  type Case = [string, ServiceDisks[], Partial<DiskDto>[], DiskGrouping['unplacedRootFolders']?];
  it.each<Case>([
    [
      'free space within the tolerance: one disk',
      [
        input(sonarr, [mount('/a', 50 * GB, 20 * GB)]),
        input(radarr, [mount('/b', 50 * GB, 20 * GB + 0.5 * GiB)]),
      ],
      [
        {
          key: `disk:${50 * GB}`,
          paths: ['/a', '/b'],
          freeBytes: 20 * GB,
          services: [sonarr, radarr],
        },
      ],
    ],
    [
      'same total, clearly different free: two disks, keys disambiguated by name',
      [input(sonarr, [mount('/a', 4 * TB, 1 * TB), mount('/b', 4 * TB, 3 * TB)])],
      [
        { key: `disk:${4 * TB}:/a`, name: '/a' },
        { key: `disk:${4 * TB}:/b`, name: '/b' },
      ],
    ],
    [
      'a free-only root folder 300 GB away from a 45 TB disk is not placed there',
      [input(radarr, [mount('/movies', 45 * TB, 2.6 * TB)], [rf('/movies', 2.9 * TB)])],
      [{ name: '/movies', isMedia: false }],
      [{ path: '/movies', service: radarr, freeBytes: 2.9 * TB }],
    ],
    [
      'the exact match wins when a big disk is also close',
      [
        input(
          radarr,
          [mount('/nas', 45 * TB, 700 * GB), mount('/ssd', 2 * TB, 500 * GB)],
          [rf('/films', 500 * GB)],
        ),
      ],
      [
        { name: '/ssd', isMedia: true, rootFolders: ['/films'] },
        { name: '/nas', isMedia: false },
      ],
    ],
    [
      'two 20 TB disks 150 GB apart stay two disks',
      [
        input(sonarr, [mount('/a', 20 * TB, 3 * TB)]),
        input(radarr, [mount('/b', 20 * TB, 3.15 * TB)]),
      ],
      [
        { key: `disk:${20 * TB}:/a`, services: [sonarr] },
        { key: `disk:${20 * TB}:/b`, services: [radarr] },
      ],
    ],
    [
      'a free-only root folder matching two disks: the path breaks the tie',
      [
        input(
          radarr,
          [mount('/a', 1 * TB, 100 * GB), mount('/b', 2 * TB, 100.5 * GB)],
          [rf('/b/movies', 100 * GB)],
        ),
      ],
      [
        { name: '/b', isMedia: true, rootFolders: ['/b/movies'] },
        { name: '/a', isMedia: false },
      ],
    ],
    [
      'a free-only root folder matching two disks that its path cannot tell apart: unplaced',
      [
        input(
          radarr,
          [mount('/a', 1 * TB, 100 * GB), mount('/b', 2 * TB, 100.5 * GB)],
          [rf('/c/movies', 100 * GB)],
        ),
      ],
      [
        { name: '/a', isMedia: false },
        { name: '/b', isMedia: false },
      ],
      [{ path: '/c/movies', service: radarr, freeBytes: 100 * GB }],
    ],
    [
      'the path never places a root folder alone: its figures must match',
      [input(radarr, [mount('/', 915 * GB, 456 * GB)], [rf('/tv', 2.6 * TB)])],
      [{ name: '/', isMedia: false, rootFolders: [] }],
      [{ path: '/tv', service: radarr, freeBytes: 2.6 * TB }],
    ],
    [
      'a missing root folder (no free space) is unplaced',
      [input(radarr, [mount('/movies', 4 * TB, 1 * TB)], [rf('/movies', null)])],
      [{ name: '/movies', isMedia: false }],
      [{ path: '/movies', service: radarr, freeBytes: null }],
    ],
    [
      'a Sonarr root folder matching no reading is a disk of its own',
      [
        input(sonarr, system(456 * GB), [
          srf('/tv', 2.6 * TB, 45 * TB),
          srf('/tv-anime', 2.6 * TB, 45 * TB),
        ]),
      ],
      [
        {
          key: `disk:${45 * TB}`,
          name: '/tv',
          paths: ['/tv', '/tv-anime'],
          rootFolders: ['/tv', '/tv-anime'],
          isMedia: true,
          services: [sonarr],
        },
        { name: '/', isMedia: false },
      ],
    ],
    [
      'a free-only folder lands on a disk made from a Sonarr folder on the same volume',
      // Neither app lists the NAS in /diskspace.
      [
        input(sonarr, system(456 * GB), [srf('/tv', 2.6 * TB, 45 * TB)]),
        input(radarr, system(456 * GB), [rf('/movies', 2.6 * TB)]),
      ],
      [
        {
          key: `disk:${45 * TB}`,
          name: '/tv',
          totalBytes: 45 * TB,
          isMedia: true,
          rootFolders: ['/movies', '/tv'],
          services: [sonarr, radarr],
        },
        { name: '/', isMedia: false, services: [sonarr, radarr] },
      ],
    ],
    [
      'a Sonarr root folder needs the total to match too',
      [input(sonarr, [mount('/data', 8 * TB, 1 * TB)], [srf('/data/tv', 1 * TB, 4 * TB)])],
      [
        { name: '/data/tv', totalBytes: 4 * TB, isMedia: true },
        { name: '/data', isMedia: false },
      ],
    ],
    [
      'zero-size and blank entries are ignored',
      [
        input(
          sonarr,
          [mount('/proc', 0, 0), mount('', 1 * TB, 1 * GB), mount('  ', 1 * TB, 1 * GB)],
          [srf('', 1 * GB, 1 * TB), rf('  ', 1 * GB)],
        ),
      ],
      [],
    ],
    [
      'the first label names the disk',
      [
        input(sonarr, [mount('/a', 1 * TB, 1 * GB, ''), mount('/b', 1 * TB, 1 * GB, 'tank')]),
        input(radarr, [mount('/c', 1 * TB, 1 * GB, 'other')]),
      ],
      [{ name: 'tank', label: 'tank', paths: ['/a', '/b', '/c'] }],
    ],
    [
      'no label: the shortest path holding a root folder, else the shortest path',
      [
        input(
          radarr,
          [mount('/', 1 * TB, 10 * GB), mount('/mnt/media', 1 * TB, 10 * GB)],
          [rf('/mnt/media/movies', 10 * GB)],
        ),
        input(sonarr, [mount('/srv', 2 * TB, 10 * GB), mount('/backup', 2 * TB, 10 * GB)]),
      ],
      [{ name: '/mnt/media', paths: ['/', '/mnt/media'] }, { name: '/srv' }],
    ],
    [
      'sorted media first, then by name',
      [
        input(
          sonarr,
          [mount('/z', 1 * TB, 1 * GB), mount('/b', 2 * TB, 1 * GB), mount('/m', 3 * TB, 1 * GB)],
          [srf('/z/tv', 1 * GB, 1 * TB), srf('/m/tv', 1 * GB, 3 * TB)],
        ),
      ],
      [{ name: '/m' }, { name: '/z' }, { name: '/b' }],
    ],
    [
      'free space above total never gives negative used space',
      [input(sonarr, [mount('/data', 10 * GB, 12 * GB)])],
      [{ usedBytes: 0 }],
    ],
    ['nothing in, nothing out', [], []],
  ])('%s', (_name, inputs, expected, unplaced = []) => {
    const out = mergeDisks(inputs);
    expect(out.disks).toHaveLength(expected.length);
    expected.forEach((e, i) => expect(out.disks[i]).toMatchObject(e));
    expect(out.unplacedRootFolders).toEqual(unplaced);
  });

  it.each([
    ['/a fuller', 1 * TB, 3 * TB],
    ['/b fuller', 3 * TB, 1 * TB],
  ])('same size, same name: each disk keeps its key whatever the free space (%s)', (_n, a, b) => {
    const { disks } = mergeDisks([
      input(sonarr, [mount('/a', 4 * TB, a, 'nas'), mount('/b', 4 * TB, b, 'nas')]),
    ]);
    expect(Object.fromEntries(disks.map((d) => [d.paths.join(','), d.key]))).toEqual({
      '/a': `disk:${4 * TB}:nas`,
      '/b': `disk:${4 * TB}:nas:2`,
    });
  });

  it.each([
    ['Sonarr fuller', 1 * TB, 3 * TB],
    ['Radarr fuller', 3 * TB, 1 * TB],
  ])('same size, name and paths: the services keep the keys apart (%s)', (_n, a, b) => {
    const { disks } = mergeDisks([
      input(sonarr, [mount('/data', 4 * TB, a)]),
      input(radarr, [mount('/data', 4 * TB, b)]),
    ]);
    expect(Object.fromEntries(disks.map((d) => [d.services[0]!.name, d.key]))).toEqual({
      Sonarr: `disk:${4 * TB}:/data`,
      Radarr: `disk:${4 * TB}:/data:2`,
    });
  });

  it('marks pinned disks', () => {
    const { disks } = mergeDisks(
      [input(sonarr, [mount('/a', 1 * TB, 1 * GB), mount('/b', 2 * TB, 1 * GB)])],
      new Set([`disk:${2 * TB}`, 'disk:gone']),
    );
    expect(disks.map((d) => [d.name, d.pinned])).toEqual([
      ['/a', false],
      ['/b', true],
    ]);
  });

  it('lists an instance once even when it reports a disk twice', () => {
    const { disks } = mergeDisks([
      input(sonarr, [mount('/data', 10 * GB, 5 * GB), mount('/data/', 10 * GB, 4.5 * GB)]),
    ]);
    expect(disks).toHaveLength(1);
    expect(disks[0]!.services).toEqual([sonarr]);
    expect(disks[0]!.paths).toEqual(['/data']);
    expect(disks[0]!.freeBytes).toBe(4.5 * GB);
  });
});

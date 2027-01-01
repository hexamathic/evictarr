import { describe, expect, it } from 'vitest';
import {
  mergeDisks,
  mountFor,
  normalisePath,
  type DiskService,
  type ServiceDisks,
} from './merge.js';

const GB = 1024 ** 3;
const sonarr: DiskService = { id: 1, name: 'Sonarr', type: 'sonarr' };
const radarr: DiskService = { id: 2, name: 'Radarr', type: 'radarr' };
const radarr4k: DiskService = { id: 3, name: 'Radarr 4K', type: 'radarr' };

const disk = (path: string, totalGb: number, freeGb: number, label?: string | null) => ({
  path,
  label,
  totalSpace: totalGb * GB,
  freeSpace: freeGb * GB,
});
const input = (
  service: DiskService,
  diskSpace: ServiceDisks['diskSpace'],
  rootFolders: string[] = [],
): ServiceDisks => ({ service, diskSpace, rootFolders: rootFolders.map((path) => ({ path })) });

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

describe('mergeDisks', () => {
  it.each<[string, ServiceDisks[], Partial<ReturnType<typeof mergeDisks>[number]>[]]>([
    [
      'flags the mount holding a root folder as media',
      [input(sonarr, [disk('/', 50, 20), disk('/data', 1000, 400)], ['/data/tv'])],
      [
        { path: '/data', isMedia: true, rootFolders: ['/data/tv'], usedBytes: 600 * GB },
        { path: '/', isMedia: false, rootFolders: [] },
      ],
    ],
    [
      '/data does not hold /database',
      [input(sonarr, [disk('/', 50, 20), disk('/data', 1000, 400)], ['/database/tv'])],
      [
        { path: '/', isMedia: true, rootFolders: ['/database/tv'] },
        { path: '/data', isMedia: false },
      ],
    ],
    [
      'trailing slashes on mounts and root folders',
      [input(sonarr, [disk('/data/', 1000, 400)], ['/data/tv/'])],
      [{ path: '/data', key: `/data|${1000 * GB}`, rootFolders: ['/data/tv'], isMedia: true }],
    ],
    [
      'windows paths',
      [input(radarr, [disk('C:\\', 200, 50), disk('D:\\', 4000, 1000)], ['D:\\Movies\\'])],
      [
        { path: 'D:\\', isMedia: true, rootFolders: ['D:\\Movies'] },
        { path: 'C:\\', isMedia: false },
      ],
    ],
    [
      'merges the same disk across instances, lowest free space, union of folders',
      [
        input(sonarr, [disk('/data', 1000, 400, 'tank')], ['/data/tv']),
        input(radarr, [disk('/data', 1000, 390)], ['/data/movies']),
      ],
      [
        {
          path: '/data',
          label: 'tank',
          freeBytes: 390 * GB,
          usedBytes: 610 * GB,
          rootFolders: ['/data/movies', '/data/tv'],
          services: [sonarr, radarr],
        },
      ],
    ],
    [
      'media on one instance makes the merged disk media',
      [
        input(sonarr, [disk('/data', 1000, 400)], []),
        input(radarr, [disk('/data', 1000, 400)], ['/data/movies']),
      ],
      [{ path: '/data', isMedia: true, services: [sonarr, radarr] }],
    ],
    [
      'same path, different total: two disks',
      [
        input(radarr, [disk('/data', 1000, 400)], ['/data/movies']),
        input(radarr4k, [disk('/data', 8000, 2000)], ['/data/movies4k']),
      ],
      [
        { key: `/data|${1000 * GB}`, services: [radarr], rootFolders: ['/data/movies'] },
        { key: `/data|${8000 * GB}`, services: [radarr4k], rootFolders: ['/data/movies4k'] },
      ],
    ],
    [
      'zero-size mounts are ignored',
      [input(sonarr, [disk('/proc', 0, 0), disk('/data', 1000, 400)], ['/data/tv'])],
      [{ path: '/data' }],
    ],
    [
      'a root folder on an ignored mount does not fall through to a smaller one',
      [input(sonarr, [disk('/', 50, 20), disk('/data', 0, 0)], ['/data/tv'])],
      [{ path: '/', isMedia: false, rootFolders: [] }],
    ],
    [
      'a mount with an empty path is ignored and holds no root folder',
      [input(sonarr, [disk('', 100, 50), disk('  ', 100, 50), disk('/data', 50, 20)], ['/tv'])],
      [{ path: '/data', isMedia: false, rootFolders: [] }],
    ],
    [
      'a root folder with an empty path is ignored',
      [input(sonarr, [disk('/', 50, 20)], ['', '  '])],
      [{ path: '/', isMedia: false, rootFolders: [] }],
    ],
    [
      'sorted media first, then by path',
      [
        input(
          sonarr,
          [disk('/z', 10, 5), disk('/b', 10, 5), disk('/media', 10, 5), disk('/a', 10, 5)],
          ['/media/tv', '/z/tv'],
        ),
      ],
      [{ path: '/media' }, { path: '/z' }, { path: '/a' }, { path: '/b' }],
    ],
    [
      'free space above total never gives negative used space',
      [input(sonarr, [disk('/data', 10, 12)])],
      [{ usedBytes: 0 }],
    ],
    ['nothing in, nothing out', [], []],
  ])('%s', (_name, inputs, expected) => {
    const out = mergeDisks(inputs);
    expect(out).toHaveLength(expected.length);
    expected.forEach((e, i) => expect(out[i]).toMatchObject(e));
  });

  it('lists an instance once even when it reports a mount twice', () => {
    const [d] = mergeDisks([input(sonarr, [disk('/data', 10, 5), disk('/data/', 10, 4)])]);
    expect(d!.services).toEqual([sonarr]);
    expect(d!.freeBytes).toBe(4 * GB);
  });
});

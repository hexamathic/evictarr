import { describe, expect, it } from 'vitest';
import type { mediaItem } from '../db/schema.js';
import { createService, storePlexMachineId } from '../services/service-repo.js';
import { createTestContext } from '../../test/helpers.js';
import { mediaDtoContext } from './context.js';
import { mediaLinks, PLEX_APP_URL, type LinkService, type MediaDtoContext } from './links.js';

type Row = typeof mediaItem.$inferSelect;

const svc = (s: Partial<LinkService> & Pick<LinkService, 'id' | 'type' | 'name'>): LinkService => ({
  url: `http://${s.type}.lan:1234`,
  externalUrl: null,
  enabled: true,
  machineId: null,
  ...s,
});
const sonarr = svc({ id: 1, type: 'sonarr', name: 'Sonarr' });
const radarr = svc({ id: 2, type: 'radarr', name: 'Radarr 4K' });
const plex = svc({ id: 3, type: 'plex', name: 'Plex', machineId: 'abc123' });
const tautulli = svc({ id: 4, type: 'tautulli', name: 'Tautulli' });
const seerr = svc({ id: 5, type: 'seerr', name: 'Seerr' });

const ctxOf = (...services: LinkService[]): MediaDtoContext => ({
  services: new Map(services.map((s) => [s.id, s])),
  whitelists: new Map(),
});
const all = [sonarr, radarr, plex, tautulli];

const row = (r: Partial<Row>): Row =>
  ({
    type: 'movie',
    arrServiceId: null,
    tmdbId: null,
    plexRatingKey: null,
    matchStatus: 'matched',
    facts: {},
    ...r,
  }) as Row;

const plexDetails = (base: string, key: string) =>
  `${base}#!/server/abc123/details?key=%2Flibrary%2Fmetadata%2F${key}`;

describe('mediaLinks', () => {
  it.each<[string, Row, LinkService[], [string, string][]]>([
    [
      'matched movie: Radarr by slug, Plex on app.plex.tv, Tautulli',
      row({ arrServiceId: 2, tmdbId: 27205, plexRatingKey: '101', facts: { titleSlug: '27205' } }),
      all,
      [
        ['Radarr 4K', 'http://radarr.lan:1234/movie/27205'],
        ['Plex', plexDetails(PLEX_APP_URL, '101')],
        ['Tautulli', 'http://tautulli.lan:1234/info?rating_key=101&source=history'],
      ],
    ],
    [
      'Radarr without a slug falls back to the TMDB id',
      row({ arrServiceId: 2, tmdbId: 603, matchStatus: 'arr_only' }),
      all,
      [['Radarr 4K', 'http://radarr.lan:1234/movie/603']],
    ],
    [
      'Radarr with neither slug nor TMDB id has no link',
      row({ arrServiceId: 2, matchStatus: 'arr_only' }),
      all,
      [],
    ],
    [
      'series: Sonarr by slug',
      row({ type: 'series', arrServiceId: 1, facts: { titleSlug: 'the-office-us' } }),
      all,
      [['Sonarr', 'http://sonarr.lan:1234/series/the-office-us']],
    ],
    [
      'Sonarr without a slug (cached before slugs) has no link',
      row({ type: 'series', arrServiceId: 1, tmdbId: 1396 }),
      all,
      [],
    ],
    [
      'unmatched: only Plex and Tautulli',
      row({ plexRatingKey: '7', matchStatus: 'unmatched' }),
      all,
      [
        ['Plex', plexDetails(PLEX_APP_URL, '7')],
        ['Tautulli', 'http://tautulli.lan:1234/info?rating_key=7&source=history'],
      ],
    ],
    [
      'external URLs win, trailing slashes trimmed; Plex uses its own web app',
      row({ arrServiceId: 2, tmdbId: 1, plexRatingKey: '9' }),
      [
        { ...radarr, url: 'http://radarr:7878/', externalUrl: 'https://radarr.example.com/' },
        { ...plex, externalUrl: 'https://plex.example.com//' },
        { ...tautulli, url: 'http://tautulli:8181/tautulli/' },
      ],
      [
        ['Radarr 4K', 'https://radarr.example.com/movie/1'],
        ['Plex', plexDetails('https://plex.example.com/web/index.html', '9')],
        ['Tautulli', 'http://tautulli:8181/tautulli/info?rating_key=9&source=history'],
      ],
    ],
    [
      'disabled services and Plex without a machine id are skipped',
      row({ arrServiceId: 2, tmdbId: 1, plexRatingKey: '9' }),
      [
        { ...radarr, enabled: false },
        { ...plex, machineId: null },
        { ...tautulli, enabled: false },
      ],
      [],
    ],
    ['an arr service id that no longer exists', row({ arrServiceId: 99, tmdbId: 1 }), all, []],
    [
      'Seerr: movies by TMDB id',
      row({ tmdbId: 27205, plexRatingKey: '101', matchStatus: 'unmatched' }),
      [seerr],
      [['Seerr', 'http://seerr.lan:1234/movie/27205']],
    ],
    [
      'Seerr: series under /tv, with the TMDB id its requests carry when the item has none',
      row({ type: 'series', facts: { seerr: { mediaId: 1, tmdbId: 1396, requests: [] } } }),
      [seerr],
      [['Seerr', 'http://seerr.lan:1234/tv/1396']],
    ],
    [
      'Seerr: the external URL wins',
      row({ type: 'series', tmdbId: 1 }),
      [{ ...seerr, url: 'http://seerr:5055', externalUrl: 'https://requests.example.com/' }],
      [['Seerr', 'https://requests.example.com/tv/1']],
    ],
    [
      'Seerr: no TMDB id, or Seerr disabled, means no link',
      row({ type: 'series', tvdbId: 81189, facts: { seerr: { tmdbId: 'x' } } }),
      [seerr, { ...seerr, id: 6, enabled: false }],
      [],
    ],
    ['Seerr disabled', row({ tmdbId: 1 }), [{ ...seerr, enabled: false }], []],
    [
      'odd slugs are encoded',
      row({ type: 'series', arrServiceId: 1, facts: { titleSlug: 'a/b?c' } }),
      all,
      [['Sonarr', 'http://sonarr.lan:1234/series/a%2Fb%3Fc']],
    ],
  ])('%s', (_name, r, services, expected) => {
    expect(mediaLinks(r, ctxOf(...services)).map((l) => [l.label, l.url])).toEqual(expected);
  });

  it('tags each link with its service type', () => {
    const links = mediaLinks(
      row({ arrServiceId: 2, tmdbId: 1, plexRatingKey: '1' }),
      ctxOf(...all),
    );
    expect(links.map((l) => l.service)).toEqual(['radarr', 'plex', 'tautulli']);
  });
});

describe('mediaDtoContext', () => {
  it('never stores an empty Plex machine id', () => {
    const { db } = createTestContext();
    const p = createService(db, {
      type: 'plex',
      name: 'Plex',
      url: 'http://plex:32400',
      apiKey: 'k',
      enabled: true,
    });
    storePlexMachineId(db, p, '');
    expect(mediaDtoContext(db).services.get(p.id)?.machineId).toBeNull();
  });

  it('never puts a key, token or URL password into links', () => {
    const { db } = createTestContext();
    const secrets = [
      'radarr-secret-key',
      'plex-secret-token',
      'tautulli-secret-key',
      'hunter2',
      'seerr-secret-key',
    ];
    const add = (type: LinkService['type'], url: string, apiKey: string) =>
      createService(db, { type, name: type, url, apiKey, enabled: true });
    const r = add('radarr', 'http://radarr:7878', secrets[0]!);
    const p = add('plex', 'http://plex:32400', secrets[1]!);
    add('tautulli', 'http://tautulli:8181', secrets[2]!);
    add('seerr', 'http://seerr:5055', secrets[4]!);
    storePlexMachineId(db, p, 'machine-1');
    // A row saved before user:pass@ URLs were rejected.
    db.$client
      .prepare(`UPDATE service SET url = 'http://admin:hunter2@radarr:7878' WHERE id = ?`)
      .run(r.id);

    const ctx = mediaDtoContext(db);
    const links = mediaLinks(row({ arrServiceId: r.id, tmdbId: 5, plexRatingKey: '5' }), ctx);
    expect(links).toHaveLength(4);
    expect(links[3]!.url).toBe('http://seerr:5055/movie/5');
    const text = JSON.stringify({ links, services: [...ctx.services.values()] });
    for (const secret of secrets) expect(text).not.toContain(secret);
    expect(links[0]!.url).toBe('http://radarr:7878/movie/5');
  });
});

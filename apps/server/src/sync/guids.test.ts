import { describe, expect, it } from 'vitest';
import { parsePlexGuids } from './guids.js';
import { commonSuffixSegments, dirname } from './paths.js';

describe('parsePlexGuids', () => {
  it.each([
    [
      'new agent Guid array',
      'plex://movie/5d77',
      [{ id: 'imdb://tt1375666' }, { id: 'tmdb://27205' }, { id: 'tvdb://525' }],
      { tmdbId: 27205, tvdbId: 525, imdbId: 'tt1375666' },
    ],
    [
      'legacy imdb agent',
      'com.plexapp.agents.imdb://tt0133093?lang=en',
      [],
      { tmdbId: null, tvdbId: null, imdbId: 'tt0133093' },
    ],
    [
      'legacy themoviedb agent',
      'com.plexapp.agents.themoviedb://603?lang=en',
      [],
      { tmdbId: 603, tvdbId: null, imdbId: null },
    ],
    [
      'legacy thetvdb agent (episode-style path)',
      'com.plexapp.agents.thetvdb://81189/1/1?lang=en',
      [],
      { tmdbId: null, tvdbId: 81189, imdbId: null },
    ],
    [
      'HAMA agent',
      'com.plexapp.agents.hama://tvdb-81189?lang=en',
      [],
      { tmdbId: null, tvdbId: 81189, imdbId: null },
    ],
    [
      'xbmcnfo with imdb id',
      'com.plexapp.agents.xbmcnfoimdb://tt0903747?lang=xn',
      [],
      { tmdbId: null, tvdbId: null, imdbId: 'tt0903747' },
    ],
    ['local media has no ids', 'local://103', [], { tmdbId: null, tvdbId: null, imdbId: null }],
    ['nothing at all', undefined, undefined, { tmdbId: null, tvdbId: null, imdbId: null }],
  ])('%s', (_name, guid, guids, expected) => {
    expect(parsePlexGuids(guid, guids)).toEqual(expected);
  });

  it('prefers the Guid array over the primary guid', () => {
    expect(parsePlexGuids('com.plexapp.agents.themoviedb://1', [{ id: 'tmdb://2' }]).tmdbId).toBe(
      2,
    );
  });

  it('ignores malformed ids', () => {
    expect(
      parsePlexGuids(undefined, [{ id: 'tmdb://abc' }, { id: 'imdb://123' }, { id: 'tvdb://0' }]),
    ).toEqual({
      tmdbId: null,
      tvdbId: null,
      imdbId: null,
    });
  });
});

describe('paths', () => {
  it('counts shared trailing segments across docker mounts', () => {
    expect(
      commonSuffixSegments('/data/media/movies/Inception (2010)', '/movies/Inception (2010)'),
    ).toBe(2);
    expect(
      commonSuffixSegments('/data/media/movies/Inception (2010)', '/movies4k/Inception (2010)'),
    ).toBe(1);
    expect(commonSuffixSegments('/a/b', '/c/d')).toBe(0);
    expect(commonSuffixSegments('D:\\Media\\Movies\\X', '/movies/X/')).toBe(1);
  });
  it('takes the directory of a file', () => {
    expect(dirname('/movies/X/x.mkv')).toBe('/movies/X');
  });
});

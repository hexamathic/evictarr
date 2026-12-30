import type { MediaItemDto } from '@evictarr/shared';

/**
 * Values of the Library's "Requested by" filter. User names are prefixed, so no name (even one
 * starting with a colon) can be mistaken for "any" or "none".
 */
export const ANY_REQUEST = 'any';
export const NOT_REQUESTED = 'none';
const USER_PREFIX = 'user:';

export const requesterFilterValue = (user: string) => `${USER_PREFIX}${user}`;

/** The user name in a filter value, or null when it is not a user filter. */
export const requesterOf = (filter: string | undefined): string | null =>
  filter?.startsWith(USER_PREFIX) ? filter.slice(USER_PREFIX.length) : null;

/**
 * Whether an item passes the "Requested by" filter. Items without Seerr data never pass a
 * filter; an unknown filter value filters nothing. Pure.
 */
export function requestedByMatches(m: Pick<MediaItemDto, 'requests'>, filter?: string): boolean {
  if (!filter) return true;
  const user = requesterOf(filter);
  if (filter !== ANY_REQUEST && filter !== NOT_REQUESTED && user === null) return true;
  if (m.requests === null) return false;
  if (filter === NOT_REQUESTED) return m.requests.length === 0;
  if (filter === ANY_REQUEST) return m.requests.length > 0;
  return m.requests.some((r) => r.user === user);
}

import { describe, expect, it } from 'vitest';
import { ANY_REQUEST, NOT_REQUESTED, requestedByMatches, requesterFilterValue } from './requests';

const req = (user: string) => ({ user, requestedAt: '2024-01-01T00:00:00Z', is4k: false });

describe('requestedByMatches', () => {
  it.each<[string, { requests: ReturnType<typeof req>[] | null }, string | undefined, boolean]>([
    ['no filter', { requests: null }, undefined, true],
    ['any: requested', { requests: [req('Alice')] }, ANY_REQUEST, true],
    ['any: never requested', { requests: [] }, ANY_REQUEST, false],
    ['none: never requested', { requests: [] }, NOT_REQUESTED, true],
    ['none: no Seerr data', { requests: null }, NOT_REQUESTED, false],
    ['user', { requests: [req('Alice')] }, requesterFilterValue('Alice'), true],
    ['other user', { requests: [req('Bob')] }, requesterFilterValue('Alice'), false],
    // A user literally named like a sentinel never collides with it.
    ['user named "any"', { requests: [] }, requesterFilterValue('any'), false],
    ['user named ":none"', { requests: [req(':none')] }, requesterFilterValue(':none'), true],
    ['unknown value filters nothing', { requests: [] }, 'Alice', true],
  ])('%s', (_name, item, filter, expected) => {
    expect(requestedByMatches(item, filter)).toBe(expected);
  });
});

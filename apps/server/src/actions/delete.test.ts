import { describe, expect, it } from 'vitest';
import { IntegrationError } from '../integrations/index.js';
import { deleteClearlyRefused } from './delete.js';

describe('deleteClearlyRefused', () => {
  it.each([
    ['404 not found', new IntegrationError('Radarr', 'x', 404), true],
    ['400 bad request', new IntegrationError('Radarr', 'x', 400), true],
    ['401 bad key', new IntegrationError('Radarr', 'x', 401), true],
    ['redirect (never followed)', new IntegrationError('Radarr', 'x', 302), true],
    ['500 server error', new IntegrationError('Radarr', 'x', 500), false],
    ['503 unavailable', new IntegrationError('Radarr', 'x', 503), false],
    ['timeout / network error (no status)', new IntegrationError('Radarr', 'x'), false],
    ['unexpected error', new Error('boom'), false],
  ])('%s -> %s', (_case, err, expected) => {
    expect(deleteClearlyRefused(err)).toBe(expected);
  });
});

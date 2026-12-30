/** Registers the mock stack (scripts/mock-stack.ts) as services in a running dev server. */
import * as f from '../test/msw/fixtures.js';

const api = process.env.EVICTARR_API_URL ?? 'http://localhost:7474';
const BASE = Number(process.env.MOCK_PORT_BASE ?? 7481);
const services = [
  { type: 'plex', name: 'Plex (mock)', url: `http://localhost:${BASE + 0}`, apiKey: f.PLEX_TOKEN },
  {
    type: 'tautulli',
    name: 'Tautulli (mock)',
    url: `http://localhost:${BASE + 1}`,
    apiKey: f.TAUTULLI_KEY,
  },
  {
    type: 'sonarr',
    name: 'Sonarr (mock)',
    url: `http://localhost:${BASE + 2}`,
    apiKey: f.SONARR_KEY,
  },
  {
    type: 'radarr',
    name: 'Radarr (mock)',
    url: `http://localhost:${BASE + 3}`,
    apiKey: f.RADARR_KEY,
  },
  {
    type: 'radarr',
    name: 'Radarr 4K (mock)',
    url: `http://localhost:${BASE + 4}`,
    apiKey: f.RADARR4K_KEY,
  },
  {
    type: 'seerr',
    name: 'Seerr (mock)',
    url: `http://localhost:${BASE + 6}`,
    apiKey: f.SEERR_KEY,
  },
];
for (const s of services) {
  const res = await fetch(`${api}/api/services`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...s, enabled: true }),
  });
  console.log(`${s.name}: ${res.status}${res.ok ? '' : ` ${await res.text()}`}`);
}

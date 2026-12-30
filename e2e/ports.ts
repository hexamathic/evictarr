/** Ports for the isolated e2e stack, away from a running dev setup (7474, 5173, 7481-7487). */
export const APP_PORT = 7475;
export const MOCK_PORT_BASE = 7491;
export const mockUrl = {
  plex: `http://localhost:${MOCK_PORT_BASE}`,
  tautulli: `http://localhost:${MOCK_PORT_BASE + 1}`,
  sonarr: `http://localhost:${MOCK_PORT_BASE + 2}`,
  radarr: `http://localhost:${MOCK_PORT_BASE + 3}`,
  radarr4k: `http://localhost:${MOCK_PORT_BASE + 4}`,
  webhook: `http://localhost:${MOCK_PORT_BASE + 5}`,
  seerr: `http://localhost:${MOCK_PORT_BASE + 6}`,
};

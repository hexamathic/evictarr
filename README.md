# Evictarr

A self-hosted app in the style of the *arr apps that connects to Sonarr, Radarr, Tautulli and Plex and finds media that should be deleted. Optionally it reads who requested each title from Overseerr, Jellyseerr or Seerr, and after a delete asks Seerr to check availability (it never changes Seerr's data).

> **Status:** early development (Phase 4 of [the plan](docs/PLAN.md)): service connections, library sync, rule-based lists with live preview, manual whitelist/delete through Sonarr/Radarr, per-list schedules, automatic deletion, Discord/webhook notifications and Seerr requests. Plex collections are coming next.

Global **dry-run mode is on by default**. Nothing is ever deleted until you turn it off in Settings, and deletions always go through the Sonarr/Radarr API. Automatic deletion is off per list until you turn it on; it waits at least 7 days, re-checks the watch history with Tautulli and Plex right before each delete, and is capped per 24 hours.

## Running with Docker

```yaml
services:
  evictarr:
    image: ghcr.io/hexamathic/evictarr:latest
    environment:
      - PUID=1000
      - PGID=1000
      - TZ=Etc/UTC
    volumes:
      - ./config:/config
    ports:
      - 7474:7474
    restart: unless-stopped
```

Then open http://localhost:7474 and add your services under **Settings → Services**.

## Development

Requires Node 22+ and pnpm 10.

```sh
pnpm install
pnpm dev        # API on :7474, UI on :5173
pnpm dev:mock   # optional: a fake Plex/Tautulli/Sonarr/Radarr/Seerr stack to try it without real servers
pnpm test
pnpm test:e2e   # Playwright against the mock stack (needs `pnpm --filter @evictarr/e2e exec playwright install chromium` once)
```

See [CLAUDE.md](CLAUDE.md) for all commands and the repo layout.

## License

GPL-3.0

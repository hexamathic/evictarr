# Evictarr

A self-hosted app in the style of the *arr apps that connects to Sonarr, Radarr, Tautulli and Plex and finds media that should be deleted.

> **Status:** early development (Phase 2 of [the plan](docs/PLAN.md)): service connections, library sync and a Library browser. Lists, rules and deletion are coming next.

Global **dry-run mode is on by default**. Nothing is ever deleted until you turn it off in Settings, and deletions always go through the Sonarr/Radarr API.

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

See [CLAUDE.md](CLAUDE.md) for commands and layout.

## License

GPL-3.0

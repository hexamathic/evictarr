# Dev stack: real Plex, Tautulli, Sonarr and Radarr

`docker-compose.dev.yml` runs throwaway copies of the real apps, seeded with dummy media, so
Evictarr can be tried against real APIs (including real deletes) without touching a real server.
The mock stack (`pnpm dev:mock`) stays the quick option; this one is for checking real behaviour.

| Service   | URL                   | Key / token                                              |
| --------- | --------------------- | -------------------------------------------------------- |
| Plex      | http://127.0.0.1:7501 | `PlexOnlineToken` in `.dev-stack/plex/…/Preferences.xml` |
| Tautulli  | http://127.0.0.1:7502 | `evictarrdevtautulli0000000000000`                       |
| Sonarr    | http://127.0.0.1:7503 | `evictarrdevsonarr00000000000000a`                       |
| Radarr    | http://127.0.0.1:7504 | `evictarrdevradarr00000000000000a`                       |
| Radarr 4K | http://127.0.0.1:7505 | `evictarrdevradarr4k000000000000a`                       |

The ports are bound to 127.0.0.1 and differ from the apps' defaults, so the stack can run next to
a real Plex/Tautulli/*arr on the same machine. Everything lives in `.dev-stack/` (gitignored).

## Setup

1. Get a claim token at https://plex.tv/claim (valid for 4 minutes) and start the stack:
   `PLEX_CLAIM=claim-xxxx pnpm dev:stack up -d`
2. `pnpm dev:stack:seed` (add `--register` to also add the five services to a running
   `pnpm dev` server; later runs update them rather than adding copies).

Plex has to be claimed: an unclaimed server answers the host without a token but refuses
Tautulli, Sonarr and Radarr inside the Docker network. The claimed server appears in your
plex.tv account as `evictarr-dev-plex`; remove it there when you delete the stack.
If you started without `PLEX_CLAIM`, the seed stops after Sonarr/Radarr and tells you how to
claim (`PLEX_CLAIM=… pnpm dev:stack up -d --force-recreate plex`), then run the seed again.

`pnpm dev:stack <compose args>` is `docker compose -f docker-compose.dev.yml` with PUID/PGID set
to your user (`pnpm dev:stack logs -f radarr`, `pnpm dev:stack down`).

## What the seed does

- **Media**: tiny black H.264 files (100 min movies, 45 min episodes) generated with ffmpeg in a
  container, copied per title and padded with sparse zeros to a realistic size (a "30 GB" file
  uses under 1 MB on disk). Folders carry `{tmdb-…}`/`{tvdb-…}` hints so Plex matches reliably.
- **Sonarr/Radarr**: root folders, titles added by tvdb/tmdb id (no searches), existing files
  imported, and a Plex Media Server connection so they refresh Plex after imports and deletes.
- **Plex**: libraries Movies, Movies 4K and TV Shows, scanned and matched.
- **Tautulli**: connected to Plex (config.ini edited while stopped), API key set, libraries
  refreshed.
- **Watch history** (re-runs replace it rather than add to it): Tautulli only records plays it
  sees live, so backdated plays are written into its database; Plex plays (admin account only)
  are scrobbled and then backdated with Plex's bundled SQLite. Users `alice` and `bob` exist only
  in Tautulli. Plex keeps view state per guid, so a play of Inception also marks the 4K copy
  watched in Plex (as on a real server), while Tautulli counts plays per item.

The titles and the case each one covers are in `apps/server/scripts/dev-stack/catalogue.ts`:
matched in both Radarr instances (path decides), only in 4K, `arr_only` (Radarr/Sonarr folders no
Plex library covers), unmatched (a Plex-only home video), and titles without files (ignored).

## Recorded fixtures

`pnpm dev:stack:record` (after the seed) records real responses as MSW fixtures in
`apps/server/test/msw/recorded/`. The real Evictarr clients make the requests through a fetch
wrapper, so the recordings hold exactly the paths and queries they send, plus a wrong-key 401
per service and missing-id 404s. `test/recorded.test.ts` replays them (`test/msw/recorded.ts`)
through the clients and a full sync and checks the result against the catalogue.

Before writing, the recorder replaces the Plex owner's email, username, avatar and plex.tv id
(taken from Tautulli, Plex and Preferences.xml, matched without regard to case), the server's
machine id, its country and the host details Plex and Tautulli report, and cuts long cast/crew
lists to two entries. It refuses to write anything if a key, token, account detail, plex.tv
avatar URL, or this machine's kernel build or host name is still there.
Re-record after changing a client's requests (the replay answers unknown requests with a 501
naming them) or to pick up new Plex/Tautulli/Sonarr/Radarr versions, then review the diff.
Because "days ago" is checked against the recording time, re-recording needs a fresh seed.

## Trying real deletes

Use a scratch Evictarr so your own `.dev-config` keeps dry run on:

```sh
EVICTARR_CONFIG_DIR=/tmp/evictarr-scratch EVICTARR_PORT=7476 EVICTARR_DISABLE_SCHEDULER=1 \
  pnpm --filter @evictarr/server exec tsx src/index.ts
EVICTARR_API_URL=http://127.0.0.1:7476 pnpm dev:stack:seed --register
```

Sync, build a list, turn dry run off (Settings, or `PUT /api/settings` with
`confirm: "delete for real"`) and delete from the list. What to check: the folder is gone under
`.dev-stack/media`, the title is gone from Sonarr/Radarr, an import exclusion exists only when
asked for, the Plex log shows a `/library/sections/N/refresh?path=…` from that instance, and the
item is gone from Plex and logged in Activity.

Automatic deletes need an item to be due (`deleteAt` passed) **and** on the list for at least 7
days (`addedAt`). To try one without waiting, move both back in the scratch database's
`list_item` table, then run the auto-delete job. Marking an item watched in Plex
(`/:/scrobble?identifier=com.plexapp.plugins.library&key=<ratingKey>`) first, without a sync,
shows the fresh re-check refusing it.

Re-running the seed afterwards restores the deleted titles, removes their import exclusions and
undoes views the catalogue does not have.

## Resetting

`pnpm dev:stack down`, then `rm -rf .dev-stack` (keep `.dev-stack/templates` to skip the
ffmpeg step). A fresh Plex needs a new claim token. After deletes, just re-run the seed: it
recreates missing files, re-adds missing titles and rewrites the watch history (relative to today).

## Safety

The seed and stack helpers only use the 127.0.0.1:750x addresses above. Evictarr's own safety
rules still apply: dry run is on by default, and turning it off here deletes the dummy files
through Sonarr/Radarr, which is the point of the exercise.

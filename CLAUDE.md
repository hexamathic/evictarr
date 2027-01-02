# Evictarr

Self-hosted *arr-style app: connects to Sonarr, Radarr, Tautulli and Plex (and optionally Seerr for requests) and finds media that should be deleted. Plan and decisions: `docs/PLAN.md` (read the Decisions section before changing architecture).

## Commands

- `pnpm install`: install (pnpm 10, Node >= 22; Docker/CI use Node 22)
- `pnpm dev`: server (tsx watch, http://localhost:7474) + web (Vite, http://localhost:5173, proxies `/api`)
- `pnpm dev:mock`: fake Plex/Tautulli/Sonarr/Radarr (incl. disk space and root folders) on ports 7481-7485, a webhook receiver on 7486 (`POST /hook/*`, `GET /received`) and Seerr on 7487 (Sonarr/Radarr deletes are simulated in memory; Seerr accepts the availability-sync job run) (`MOCK_ITEMS=5000` for a big library); `pnpm --filter @evictarr/server dev:mock:seed` registers them in a running dev server
- `pnpm dev:stack up -d` / `pnpm dev:stack:seed`: throwaway real Plex, Tautulli, Sonarr, Radarr and Radarr 4K in Docker on 127.0.0.1:7501-7505 with dummy media and backdated watch history (`docker-compose.dev.yml`, data in `.dev-stack/`); Plex needs a `PLEX_CLAIM` token. `pnpm dev:stack:record` re-records `apps/server/test/msw/recorded/` from it. See `docs/DEV-STACK.md`
- `pnpm test`: Vitest across all packages (`pnpm test:watch`)
- `pnpm test:e2e`: Playwright (Chromium) in `e2e/`: builds the web app, starts the mock stack on 7491-7497 and the server on 7475 with a fresh DB in `e2e/.tmp-config` and no scheduler; tests run in order and share that DB. First time: `pnpm --filter @evictarr/e2e exec playwright install chromium`
- `pnpm typecheck` / `pnpm lint` / `pnpm format` (`format:check` in CI)
- `pnpm build`: web build, then server bundle (tsup) into `apps/server/dist` with `public/` (SPA) and `drizzle/` (migrations); `pnpm start` runs it
- `pnpm db:generate`: generate a Drizzle migration after changing `apps/server/src/db/schema.ts`. Check the SQL: a table rebuild (`DROP TABLE`) cascades and deletes rows, and a test rejects it
- `docker build -f docker/Dockerfile .`: image (PUID/PGID/TZ, `/config` volume, port 7474)

Local data lives in `.dev-config/` (gitignored); set `EVICTARR_CONFIG_DIR` to change it.

## Layout

- `packages/shared`: zod schemas and DTO types used by both server and web (imported as TS source); `rules/` holds the field registry (`fields.ts`, add new rule fields there), operators, the rule tree schema (incl. "in list" references to other lists: `listRefIssues`, `referencedListIds`) and the pure evaluator
- `apps/server/src`
  - `app.ts` Fastify (zod type provider), `/api` routes and SPA serving with history fallback; `index.ts` entrypoint
  - `db/` Drizzle schema and client (migrations run on start, default settings seeded); `drizzle/` SQL migrations
  - `integrations/` typed clients (`http.ts` fetch wrapper; `sonarr`, `radarr`, `tautulli`, `plex`, `seerr` for Overseerr/Jellyseerr/Seerr requests); `testConnection()`
  - `sync/` `match.ts` (pure matching logic, incl. Seerr requests into `facts.seerr`), `sync-job.ts` (fetch + upsert), `shrink.ts`, `guids.ts`, `paths.ts`
  - `jobs/` `runner.ts` (job_run + DB lock + heartbeat), `scheduler.ts` (croner tick: sync, auto-delete after each sync and hourly, scheduled lists, and the hourly disk snapshot outside job_run), `media-lock.ts` (syncs and deletes never overlap), `auto-delete.ts` (the job: pause checks, rolling 24 h budget from `budget.ts`, per-list batches)
  - `lists/` `diff.ts` (pure list membership diff), `evaluate-list.ts` (evaluate, preview, exclusions), `refs.ts` (list resolver for "in list" rules, referencing lists, whitelist list ids), `list-repo.ts`, `timers.ts` (deletion dates after edits, 7-day auto-delete floor), `schedule.ts` (per-list cron)
  - `actions/` `delete.ts` (the only delete path: dry run, caps, per-item whitelist/membership checks, identity check, `delete_attempt` row before every DELETE, action_log), `seerr-sync.ts` (once per batch with a real `deleted` outcome, asks Seerr to run its availability sync, logged as `seerr_sync`, failures are warnings; Seerr's data is never changed), `recheck.ts` (fresh Tautulli/Plex re-check before automatic deletes), `whitelist.ts` (per list, or global with `listId: null`), `log.ts`
  - `notifications/` Discord/webhook targets (URLs are secrets, masked like keys), pure message `format.ts`, `events.ts` hooks
  - `disks/` disk usage from Sonarr/Radarr `/diskspace` + `/rootfolder`: `merge.ts` (pure: readings with the same total and free space within 0.1 % of the total, clamped to 1–10 GiB are one physical disk with many paths; root folders placed by their own free/total figures, the path only breaks ties; unplaced ones reported; key `disk:<total>`), `disk-usage.ts` (live, 60 s cache cleared on service changes, `pinned` from the `disks.pinned` setting), `history.ts` (hourly `disk_snapshot` of media and pinned disks from the scheduler tick, not a job; pure `rowsToPrune` keeps 30 days hourly, then one row per disk per UTC day)
  - `media/subject.ts` maps a media_item row to the rule subject and the API DTO; `links.ts` (pure) builds its links out to Sonarr/Radarr, Plex and Tautulli from a per-request `MediaDtoContext` (`context.ts`, no secrets)
  - `routes/` health, services, media (+ poster proxy, facets, Library actions), jobs, settings, lists, activity, notifications, disks (+ history)
- `apps/server/scripts`: `mock-stack.ts`/`mock-seed.ts` (fake services), `dev-stack/` (seed for the real dev stack: `catalogue.ts` titles and plays, `seed.ts`, `history.ts`, `stack.ts` addresses and keys, `record.ts` fixture recorder)
- `apps/server/test`: MSW server/fixtures/handlers (hand-built scenario) and `msw/recorded/` (real responses from the dev stack, replayed by `msw/recorded.ts`, checked in `recorded.test.ts`), and integration tests
- `e2e/`: Playwright config, `tests/services.setup.ts` (connects services through the UI and syncs), `tests/*.spec.ts`
- `apps/web/src`: React + TanStack Router (file routes in `routes/`, `routeTree.gen.ts` is generated by the Vite plugin and committed), TanStack Query hooks in `hooks/`, shadcn-style UI in `components/ui/`; System > Disks is `routes/system/disks.tsx` + `components/disks-view.tsx`, the sidebar widget `components/disk-widget.tsx` (pinned disks, else media disks; bar and sparkline in `components/disk-usage.tsx`)

## Safety rules (non-negotiable)

- Global dry run is ON by default (`deletion.dryRun`); nothing may be deleted while it is on.
- Deletion only through the Sonarr/Radarr API (`deleteFiles=true`), never the filesystem. Never change Seerr's data (`DELETE /media/:id` cascades to all request history): the only Seerr write is `POST /api/v1/settings/jobs/availability-sync/run` after real deletes, and that is the only `/settings` call allowed (other answers include the arr keys). Cap deletions per run by count and GB, and re-check rules against fresh Tautulli/Plex data before automatic deletes.
- Every delete, delete attempt and whitelist goes into `action_log`, which is append-only (DB triggers block UPDATE/DELETE). The one exception is deliberate: the auto-delete job does not log the same refusal for an item twice in a row (`quietRepeats`, decision 36).
- Tests and dev tooling must never call real services, least of all delete endpoints: use MSW (`onUnhandledFrame: 'error'` fails unmocked requests) or the GET-only mock stack. The one exception is the throwaway dev stack (`docker-compose.dev.yml`, only ever addressed as 127.0.0.1:7501-7505), which exists to try real deletes on dummy media; never point its scripts at another address.
- API keys, the Plex token and webhook URLs must never be returned by the API (mask them) or reach the browser (posters go through `/api/media/:id/poster`).
- Automatic deletion only runs through `jobs/auto-delete.ts` → `deleteMediaItemsLocked`: it pauses after a failed or forced sync, needs `deleteAfterDays >= AUTO_DELETE_MIN_DAYS`, and caps per rolling 24 h.

## Conventions

- Validate every external response with zod in the client; throw `IntegrationError` with messages that never include keys.
- Keep matching and rule logic pure and covered by table-driven tests.
- Small commits on `main`.

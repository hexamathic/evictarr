# Plan: self-hosted media cleanup app for Sonarr, Radarr, Tautulli and Plex

## Context
Plex libraries keep growing with media nobody watches. Maintainerr solves part of this, but it is built around Plex collections. The goal is a small open-source app in the style of the *arr apps that:
- builds user-defined **lists** from flexible rules (for example "not watched in 180 days", "never watched and added more than 90 days ago")
- lets the user **whitelist** or **delete** items from a list by hand
- **deletes through Sonarr/Radarr** so their normal callbacks run (Plex refresh, Connect notifications, import-list exclusions)
- can **auto-delete** list items N days after they joined the list
- can optionally **show a list in Plex** to server users (for example "Leaving Soon")
- is configured entirely in the UI, ships as one Docker image, and is open source

---

## Name
Names already taken in this space, so avoid them: Maintainerr, Janitorr, Deleterr, Cleanuparr, Decluttarr, Huntarr.

Suggestions (check GitHub, Docker Hub and GHCR before committing to one):
1. **Evictarr** (recommended): says what it does, fits the *arr naming, and suits the "leaving soon" idea.
2. **Expirarr**: media "expires" off the server.
3. **Sweeparr**: friendly and short.
4. **Last Call**: a name outside the *arr pattern, with a theme built in ("Last call: leaving in 7 days").

The rest of this plan uses **Evictarr** as a placeholder.

---

## Tech stack (recommended)
TypeScript across the whole app, so the backend and UI share types and validation and contributors only need one language.

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node 22 LTS | Mature, easy to self-host |
| API server | **Fastify** + `zod` (`fastify-type-provider-zod`) | Lightweight, fast, typed routes; generates OpenAPI for free |
| DB | **SQLite** (`better-sqlite3`) + **Drizzle ORM** + drizzle-kit migrations | Single file in `/config`, like the *arr apps; no extra container |
| Scheduling | `croner` (cron in-process) + a small job runner with a DB-backed lock | Simple; no Redis |
| HTTP clients | `undici`/`ofetch` with typed wrappers per service | |
| Frontend | **React + Vite + TanStack Router + TanStack Query + Tailwind + shadcn/ui** | Fast SPA, served as static files by Fastify |
| Tables | TanStack Table (virtualised) | Lists can hold thousands of items |
| Testing | Vitest, MSW (recorded API fixtures), Playwright for e2e | |
| Packaging | pnpm workspaces monorepo; multi-arch Docker image (amd64/arm64) on GHCR; GitHub Actions | |
| License | GPL-3.0, the same license as the *arr apps | |

Container conventions follow the linuxserver.io pattern: `/config` volume, `PUID`/`PGID`, `TZ`, port `7474` (or any unused port).

### Repo layout
```
evictarr/
  apps/server/        Fastify API, jobs, integrations, rule engine
    src/integrations/{sonarr,radarr,tautulli,plex}/
    src/rules/        field registry, evaluator
    src/jobs/         sync, evaluate, delete, plex-collection sync
    src/db/           drizzle schema + migrations
  apps/web/           React SPA
  packages/shared/    zod schemas, DTO types, rule field definitions
  docker/             Dockerfile, entrypoint
```

---

## Core architecture

### 1. Integrations (read and act)
- **Sonarr / Radarr** (`/api/v3`, `X-Api-Key`): list series and movies (ids, tvdb/tmdb/imdb, path, sizeOnDisk, added, tags, quality profile, monitored, status, ratings, genres). Delete with `DELETE /series/{id}?deleteFiles=true&addImportListExclusion=<opt>` and `DELETE /movie/{id}?deleteFiles=true&addImportExclusion=<opt>`. Support several instances (for example radarr + radarr-4k).
- **Tautulli** (`/api/v2?cmd=`): `get_libraries`, then `get_library_media_info` per section. This returns `last_played` and `play_count` per item in bulk and is cheap. Use `get_history` (grouped by rating_key) for per-user details such as "watched by N unique users".
- **Plex** (`X-Plex-Token`): library sections and items with `Guid` (tmdb/tvdb/imdb) and `addedAt`/`lastViewedAt`/`viewCount`. Collections are covered in section 5. The token is pasted in v1; Plex OAuth can come later.
- **Matching:** build one `media_item` per title, joining Plex `ratingKey` ↔ Tautulli `rating_key` (the same id) ↔ arr item via tmdb (movies) or tvdb (series) from the Plex GUIDs. Show unmatched items in the UI because they cannot be deleted.

### 2. Sync job (every N hours, configurable, and on demand)
Pull all sources and upsert into a local `media_item` cache so that rule evaluation is fast and works offline. Store the raw provider fields as typed columns plus a `facts` JSON for less common fields.

### 3. Rule engine
- **Field registry** (`packages/shared/rules/fields.ts`): each field declares `id`, `label`, `source`, `type` (date | number | bytes | string | enum | tags | bool), the operators it supports, and a getter. New fields are added in one place, and the UI rule builder reads the same registry.
- Starter fields: `plex.addedAt`, `plex.lastViewedAt`, `plex.viewCount`, `tautulli.lastPlayed`, `tautulli.playCount`, `tautulli.uniqueUsers`, `arr.added`, `arr.sizeOnDisk`, `arr.tags`, `arr.qualityProfile`, `arr.monitored`, `arr.status` (ended/continuing), `arr.releaseDate`, `arr.rating`, `arr.genres`, `arr.instance`, `library`.
- Operators: `eq`, `neq`, `gt`, `lt`, `between`, `contains`, `in`, `isEmpty`, and relative date operators such as `olderThanDays` and `withinDays` (for example "last watched older than 180 days, or never watched").
- **Rule tree**: nested AND/OR groups stored as JSON and validated by zod. A pure function `evaluate(tree, item) → boolean` with thorough unit tests.

### 4. Lists
Each list has a name, a media type (movie | series), a library/instance scope, a rule tree, an evaluation schedule, and an action config:
- `autoDelete: bool`, `deleteAfterDays: N`, `addImportExclusion: bool`
- `stickyItems: bool`: whether items stay on the list when they stop matching (for example after someone watches them). The default is false, so watching an item removes it from the list.
- `plex: { enabled, collectionTitle, promoteToHome, promoteToLibraryRecommended, sortByDeletionDate }`

**Evaluation (diff-based):** run the rules over the cache. Items that newly match are added with `addedToListAt = now` and `deleteAt = now + N days`. Items that no longer match are dropped unless the list is sticky. Whitelisted items are skipped.

**Item actions in the UI (bulk select):** whitelist (for this list or globally, optionally with an expiry date), delete now, and reset the timer.

### 5. "Display in Plex"
Plex playlists belong to one user, but **collections** in a shared library are visible to everyone who has access to that library. So each list with Plex display enabled gets **one collection per Plex library section**:
- Create it with `POST /library/collections?type=&title=&sectionId=&uri=server://{machineId}/com.plexapp.plugins.library/library/metadata/{keys}`, then add and remove items as the list changes.
- Optionally promote it to Home and Recommended using the section hub management endpoints (`/hubs/sections/{id}/manage`). This is how Maintainerr does it.
- Optionally sort by deletion date (custom order through the collection item `move` endpoint) so the items closest to deletion appear first.
- Optional collection summary such as "These titles leave the server soon. Watch them or ask the admin to keep them."
- Deleted or whitelisted items are removed from the collection on the next sync.

### 6. Deletion pipeline and safety
- A deletion job runs hourly: it finds list items where `autoDelete && deleteAt <= now` and the item is not whitelisted, then deletes each one through the arr API.
- **Global dry-run mode, on by default.** It logs what would be deleted without deleting anything.
- A cap on deletions per run (and on GB per run) to limit the damage from a bad rule.
- Before deleting, re-check that the item still matches using fresh Tautulli/Plex data, in case someone watched it after the last sync.
- An immutable `action_log` table records who or what deleted each item, when, the list, the size reclaimed, and the arr response.
- Optional notifications (Discord or a generic webhook) for "items added to list" and "items deleted".

### 7. Data model (Drizzle)
`service` (type, name, url, apiKey, enabled) · `media_item` (type, title, year, ids, plexRatingKey, arrServiceId, arrId, sizeBytes, dates, facts JSON, lastSyncedAt) · `list` · `list_item` (listId, mediaItemId, addedAt, deleteAt, status: active|whitelisted|deleted|removed) · `exclusion` (mediaItemId, listId nullable = global, reason, expiresAt) · `action_log` · `job_run` · `setting` (key/value) · `user` (local auth).

### 8. UI (an *arr-style layout: dark theme, left sidebar)
- **Overview**: space that can be reclaimed, upcoming deletions (next 7 or 30 days), last job runs.
- **Lists**: list cards, and an editor with a visual rule builder plus a **live preview** of matching items and total size before saving.
- **List detail**: virtualised table with poster, title, size, last watched, play count, days until deletion, and status, plus bulk actions.
- **Library**: browse the synced cache and see why each item does or does not match a list (a "rule explain" view).
- **Exclusions**, **Activity/History**.
- **Settings**: Services (add, test connection), General (dry run, caps, sync interval), Plex, Notifications, Security (auth), System (tasks with "Run now", logs, backup).
- **Auth**: built-in username/password with an option to skip it for local addresses (as Sonarr does), plus an API key for the app's own REST API.

---

## Delivery phases
1. **Scaffold**: monorepo, Fastify + Vite serving, Drizzle + migrations, Docker image, CI (lint, typecheck, test, build image).
2. **Integrations and sync (read-only)**: service settings with Test buttons, sync job, matching, Library browser. *Milestone: I can see my whole library with watch stats.*
3. **Rule engine and lists**: field registry, evaluator plus tests, rule builder UI, preview, list evaluation, manual whitelist and delete through the arr apps, action log.
4. **Scheduling and auto-delete**: job runner, cron per list, `deleteAt` countdown, dry run, caps, fresh re-check before delete, notifications.
5. **Plex display**: collection create and sync, home/recommended promotion, sort by deletion date.
6. **Release polish**: auth, docs site or README, sample docker-compose, versioning and release workflow, Unraid template.
7. **Later**: season- and episode-level rules (Sonarr episode file deletion plus unmonitoring), Overseerr/Jellyseerr fields ("requested by", "requester has watched it"), Jellyfin/Emby, disk-space-triggered rules ("delete only when free space < X").

---

## Verification
- **Unit**: rule evaluator and field operators (table-driven tests), the matching/join logic, and list diffing (add, remove, sticky, whitelist) using Vitest.
- **Integration**: service clients tested against MSW handlers built from recorded real API responses, including Sonarr/Radarr delete calls with the right query parameters.
- **Live stack**: a `docker-compose.dev.yml` with linuxserver Sonarr, Radarr, Plex and Tautulli, seeded with a few dummy media files. Run the app in **dry-run mode**, check list contents against Tautulli, then switch dry run off and confirm that a deletion removes the files, triggers Sonarr/Radarr's own Plex refresh, and removes the item from the Plex collection.
- **E2E**: Playwright covering service setup, list creation with preview, bulk whitelist, and manual delete.

---

## Decisions
Changes and clarifications made during implementation. Newest at the bottom.

1. **`media_item.matchStatus` and `removedAt`.** Every item carries a match status (`matched`, `unmatched`, `ambiguous`, `arr_only`). Items that disappear from all sources are soft-deleted (`removedAt`) rather than removed, so `list_item` and `action_log` references stay valid. Arr items with files that are not in Plex are kept as `arr_only` items (deletable later, but they have no watch stats).
2. **Multi-instance matching.** When the same tmdb/tvdb id exists in several instances (for example `radarr` and `radarr-4k`), the instance whose item path shares the longest path suffix with the Plex file path wins (this tolerates different Docker mounts). If that is still a tie the item is flagged `ambiguous` and the candidates are stored in `facts.arrCandidates`; it is never guessed.
3. **Phase 2 is strictly read-only.** The Sonarr/Radarr clients have no delete methods until Phase 3, where they are added with MSW-only tests.
4. **Poster proxy.** Posters are served through `GET /api/media/:id/poster`, so the Plex token never reaches the browser.
5. **`action_log` immutability** is enforced in the database with `BEFORE UPDATE` / `BEFORE DELETE` triggers that abort.
6. **Secrets at rest.** API keys and the Plex token are stored in plain text in SQLite (the same as the *arr apps) and are masked in API responses. An empty key on update keeps the stored one.
7. **Node version.** Node 22 is the supported and shipped runtime (Docker, CI, `.nvmrc`); `engines` is `>=22` so local development also works on newer Node.
8. **HTTP client.** The integration clients use the built-in `fetch` (Node 22) behind a small wrapper rather than `undici`/`ofetch`: no extra dependency, and MSW intercepts it directly.
9. **TypeScript 6.0.x** is pinned because typescript-eslint does not support TypeScript 7 yet.
10. **Scheduling is tick-based.** Instead of one cron expression per job that has to be rebuilt when settings change, a croner tick every 5 minutes starts any job whose interval has passed since its last run in `job_run`. This survives restarts, applies interval changes at once, and retries a failed sync after at most an hour. A sync also runs shortly after startup if one is due.
11. **A sync is all-or-nothing.** If any enabled service fails, the sync aborts and the cache is left unchanged. A partial sync (for example with Tautulli down) would make items look unwatched, which must never feed deletion rules.
12. **Stable media ids.** During upsert a row is identified by Plex ratingKey first, then by its arr item. An item keeps its id (and later its list memberships) when Plex re-keys it or when it moves between `arr_only` and Plex.
13. **Dev mock stack.** `pnpm dev:mock` serves the test fixtures as fake Plex/Tautulli/Sonarr/Radarr instances (GET only; anything else returns 405), so the app can be tried end to end without a real media server.
14. **TanStack Table v8** is used rather than the brand-new v9 major, to keep the API stable for contributors.
15. **Empty values in rules.** A comparison against an empty value (never watched, unknown size) is always false; only `isEmpty` matches it. "Not watched in 180 days" is therefore written as `lastWatched olderThanDays 180 OR lastWatched isEmpty`, and the templates do this. Empty groups are rejected, because an empty AND would match the whole library.
16. **The evaluator lives in `packages/shared`.** It is pure and has no dependencies, so the server evaluates lists with it and the same code can power client-side explanations later. `explain()` reports every node's result and the item's actual value.
17. **Caps also apply to manual deletes, and in dry run.** A request over the count or GB cap is refused as a whole (never silently truncated), so the dry run shows exactly what a real run would do.
18. **Identity check before deleting.** Before each DELETE the arr item is fetched by id and its tmdb/tvdb id compared with the cache. A restored or rebuilt Sonarr/Radarr database that reused the id can then never delete the wrong title.
19. **List item states.** `whitelisted` is derived from active exclusions on every evaluation (expired whitelists stop applying). `deleted` is final, even if the title reappears in a later sync. Changing `deleteAfterDays` shifts the deletion dates of active items by the difference, so a manually reset timer stays reset.
20. **Auto-delete is stored but not executed** until the Phase 4 job exists. The toggle is shown disabled.
21. **`tautulli.uniqueUsers` is deferred.** It needs per-user history (`get_history`), which is much heavier than the bulk `get_library_media_info`. It belongs with the Phase 4 fresh re-check, which already needs per-item Tautulli calls.
22. **Migration safety.** drizzle-kit rebuilds a table (CREATE new, copy, DROP old) for some schema changes. Inside the migration transaction `PRAGMA foreign_keys=OFF` has no effect, so the DROP would cascade and delete `list_item` rows. A test fails on any migration containing `DROP TABLE`; such changes need a hand-written migration.
23. **Hardening after the first code review.** The delete path refuses whitelisted items and, for list-driven deletes, items not active on that list; it refuses with 409 when the dry run state differs from what the user confirmed (`expectDryRun`); it re-reads dry run before every item; it refuses unknown sizes and re-checks the GB cap against the size Sonarr/Radarr reports right before the DELETE. The identity check (decision 18) now uses the ids Sonarr/Radarr itself reported (`facts.arrIds`, not Plex's), fails closed when there are none, and also compares the path. `deleteMediaItems` takes a `precheck` callback for the Phase 4 fresh re-check.
24. **Syncs and deletes never overlap.** An in-process lock (`jobs/media-lock.ts`) serialises them: syncs wait, user deletes fail fast with 409. Caps stay per request ("per run"); the lock stops parallel requests from stacking up, and a repeated request finds the items already deleted. A rolling budget across runs can come with Phase 4 if needed.
25. **A sync stops when a source shrinks sharply.** Each Plex library, Sonarr/Radarr instance and Tautulli library is compared on its own with the last successful sync (`stats.sources`): if one returns 0 items or goes missing, or under half for one that had 10+, the sync fails without changing the cache. "Sync anyway" (`POST /api/jobs/sync/run {force: true}`) accepts it, from the Library or Tasks page. Items deleted through Evictarr since the last sync are expected to be gone, and a source whose service was removed or disabled is not compared. Stats from before per-source counts skip the check once. Several Plex items matched to the same arr item are flagged `ambiguous`, since deleting one would delete the files of all.
26. **Keys stay with their address.** A stored key is reused only for the same service type and URL (on test and on update); changing the URL requires entering the key again. URLs with `user:pass@` are rejected, network error messages never contain URLs, and redirects are never followed (fetch would resend key headers and a DELETE to the new location). Turning dry run off needs `confirm: "delete for real"` in the request, not only in the UI.
27. **Left for Phase 4 (from the review):** write an "attempt" row to `action_log` before the remote DELETE, so a crash between the DELETE and the log write cannot leave a real delete unlogged (today the window is one local SQLite write); a lower bound or grace period for `deleteAfterDays` once auto-delete runs; a progress heartbeat instead of the fixed 2 h stale timeout for long syncs. "Evaluate now" deliberately works on disabled lists, since it is an explicit request.
28. **Upgrades re-sync on start.** When deletable items in the cache have no `facts.arrIds` (cached before the identity check used them), a sync runs on start, since those items cannot be deleted until then.
29. **Phase 4 requirements from the re-review.** The auto-delete job must: run after `runSync` returns, not inside it (`tryRun` refuses while the lock is held), or use `mediaLock.run`; pass each list's `listId`, so that list's own whitelist entries are honoured; re-check whitelists and list membership per item (in `precheck`), since today they are read once per batch; pause for at least one more sync after a forced "Sync anyway", because a forced sync can leave items without watch data; and land the `deleteAfterDays` minimum and the attempt row from decision 27.

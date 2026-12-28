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
30. **The auto-delete job** (`jobs/auto-delete.ts`, actor `job:auto-delete`) runs hourly and right after every successful sync, as its own job run once `runSync` has returned. It holds the media lock for the whole run (`mediaLock.run`) and calls `deleteMediaItemsLocked`, so it still goes through the one delete path and no sync or manual delete can slip in between lists. Each list is a separate batch with its own `listId` and `addImportExclusion`. Per item, whitelists and list membership are read before the fresh re-check, after it, and again synchronously right before the DELETE (manual deletes get the same per-item checks); the job also checks that the list is still enabled, unedited and on auto-delete and the item still due, and dry run is re-read right before the DELETE. Only enabled lists with auto-delete on are touched; items that can never be deleted (unmatched, ambiguous, unknown size, bigger than the GB limit on their own) are listed in the run's warnings instead of taking budget every hour.
31. **Fresh re-check before an automatic delete** (`actions/recheck.ts`): Plex `GET /library/metadata/{ratingKey}` and Tautulli `get_history` (newest row and the row count, by `rating_key` for movies and `grandparent_rating_key` for shows). Fresh and cached values are merged by taking the later date and the higher count (plays only grow, so a partial or lagging answer can never make an item look less watched), written back to the cache, and the list's rules are evaluated on the result; lists whose items changed are re-evaluated at the end of the run, so a watched item drops off at once. Any error or a 404 from Plex skips the item (fail closed). Items only in Sonarr/Radarr have no watch data anywhere and are re-evaluated on the cache. The item must still match even on sticky lists: stickiness keeps it on the list for a manual decision, never for an automatic delete.
32. **`tautulli.uniqueUsers` is deferred again.** A rule field needs its value for every item at evaluation time, but the per-item history call only exists in the re-check, just before a delete. Computing it for the whole library needs Tautulli's full history (hundreds of pages on a big server), which only makes sense as an incremental history import with its own table. That is a separate change; until then a field that is empty during evaluation would never match (decision 15) and only confuse.
33. **When auto-delete pauses.** Nothing is attempted while: no sync has run, the last sync failed (stale cache, a source down, or the shrink check stopped it), the last successful sync was forced with "Sync anyway" (it waits for one more normal sync, decision 29), or the cache needs the upgrade re-sync (decision 28). The reason is shown on the Tasks page and the list page.
34. **Caps for automatic deletion are a rolling 24-hour budget** across all lists (`jobs/budget.ts`), not per hourly run: `deletion.maxItemsPerRun` / `maxGbPerRun` per run would allow 24 times the limit a day from a bad rule. The job counts its own successful deletes in the last 24 hours plus attempts without a recorded result; in dry run it counts its "would delete" entries instead, so the dry run shows what a real run would do and turning dry run off starts with a full budget. Items are taken oldest deletion date first; what does not fit waits for a later run (never dropped, never exceeded), and a smaller item may go ahead of a big one that does not fit. Manual deletes keep the per-request rule (decision 17).
35. **A grace period for auto-delete.** `AUTO_DELETE_MIN_DAYS = 7`: a list with auto-delete needs `deleteAfterDays >= 7` (validated in `ListInput`), turning auto-delete on or shortening the days never makes an item due sooner than 7 days from the edit (`lists/timers.ts`), and the job also refuses items that joined the list less than 7 days ago. Lists saved before the job existed may have had `autoDelete` stored through the API; migration 0003 turns it off, so upgrading never starts deleting on its own.
36. **Attempt rows and a readable Activity page.** A real DELETE is preceded by a `delete_attempt` row (written after the identity and size checks, with no await before the request); the outcome is a normal `delete` row with `details.attemptId`. Activity hides attempts that have an outcome and shows the others as "Delete sent, no result". Refusals before any request carry `details.skipped` and show as "Skipped". The job does not log the same refusal twice in a row for an item, and in dry run reports each item once per deletion date (a reset timer or re-added item is reported again).
37. **Per-list schedules stay inside the tick** (decision 10). `list.schedule` is an optional 5-field cron expression (server time zone, validated with croner). The `lists` job is due when any enabled scheduled list's next cron time after its `lastEvaluatedAt` has passed, so a list is evaluated within one tick of its time and restarts neither miss nor repeat it. Lists with a schedule are evaluated on it (and on save or "Evaluate now"), not after every sync; lists without one follow the sync as before. "Run now" on the Tasks page evaluates every scheduled list. Evaluation never deletes; deletion dates are days away and the auto-delete job does the rest.
38. **Notifications** (`notifications/`, Settings → Notifications) go to any number of Discord or generic JSON webhook targets, for "items added to a list" (after sync and scheduled evaluations, not after saving or "Evaluate now", where the user sees the result) and "items deleted" (every auto-delete run that deleted or, in dry run, would have deleted something; manual deletes only when real). Webhook URLs are secrets: stored like API keys, returned only as scheme+host plus the last 4 characters, an empty URL on update keeps the stored one, redirects are not followed, and errors carry only the target's name and the HTTP status or network error code. A failing webhook never fails a job; it becomes a warning on the run. Discord messages disable mentions, since titles are arbitrary text.
39. **Job heartbeat.** Instead of the fixed 2 h stale timeout, a run counts as alive while it reports progress (`beat()` per library/instance fetched during a sync, per item during auto-delete; at most one write per 10 s) and as dead after 30 minutes without it. A long sync of a big library is no longer mistaken for a dead one.
40. **The fresh re-check fails closed without a source.** An item that is in Plex is refused automatic deletion when neither Plex nor Tautulli is enabled, since its watch data could then only come from the cache (decision 31). One enabled source is enough: a sync without Tautulli leaves its fields empty anyway. Items only in Sonarr/Radarr are still judged on the cache.
41. **A DELETE without a clear answer is charged.** When the DELETE was sent but timed out, hit a network error, got a 5xx or failed unexpectedly, Sonarr/Radarr may still have deleted the files. The failure row then carries `details.outcomeUnknown` and the live size, the 24 h budget counts it like a delete (decision 34), and Activity shows it as "Delete sent, result unknown". Only a 3xx (never followed) or 4xx answer counts as a clear refusal and frees the budget. The item is not marked deleted; the next sync shows whether it is gone.
42. **Re-enabling a list counts as turning auto-delete on.** Auto-delete only acts on enabled lists, and disabled lists are not evaluated, so their deletion dates can run out while they wait. Timer changes (`lists/timers.ts`) therefore treat auto-delete as on only while the list is enabled: enabling a list with auto-delete on lifts every date to at least 7 days from the edit (decision 35).
43. **Each item reports the mode it ran in.** Dry run is re-read before every item, so turning it on during a batch makes the rest dry runs. The delete path returns each item's outcome (deleted, would delete, sent with no clear result, refused) and mode; the job counts them per item and sends one "items deleted" notification per mode, so a dry-run item is never reported as deleted. A manual delete reports `dryRun: true` unless a real DELETE went out, and notifies only real deletes.
44. **"Items added" after auto-delete's re-evaluation.** Lists re-evaluated at the end of an auto-delete run (decision 31) send "items added to a list" like sync and scheduled evaluations (decision 38). Otherwise an item that joined a scheduled list there would never be announced, since the list's next scheduled evaluation finds it already on the list.
45. **Waiting for the media lock counts as progress.** A sync or auto-delete run queued behind a long run of the other beats once a minute while it waits (`mediaLock.run(fn, beat)`), so a "Run now" that waits more than 30 minutes is not taken for dead and started a second time (decision 39). Its own progress reports take over once it holds the lock.
46. **An item due on several lists falls back to the next one.** It is still charged to the 24 h budget once, for the list it is due on first (decision 34), but if that list refuses it (for example a sticky list it no longer matches with fresh data), the next list it is due on gets a turn in the same run, through the full delete path with that list's own checks. Before, it was only ever tried on the first list and could wait there forever.
47. **One DELETE per item per run; a timeout status is not a refusal.** The delete path tells a refusal before any request (`refused`, `details.skipped`) apart from a DELETE that was sent and clearly answered 3xx/4xx (`rejected`). Only `refused` items fall back to the next list they are due on (decision 46), so an item is never sent DELETE twice in one run. 408 and 499 are timeouts (often a proxy giving up while Sonarr/Radarr is still deleting), not refusals: they are "result unknown" and charged like a 5xx. Corrects decision 41, which counted every 3xx/4xx as a clear refusal.
48. **A "result unknown" item waits for the next sync.** An item with a DELETE sent without a clear result (`outcomeUnknown`, or an attempt row with no outcome) since the last successful sync started is not sent DELETE again until a sync shows whether it is gone (decision 41). The auto-delete job leaves it out before the budget and names it in the run's warnings; the delete path refuses it for every caller (`skipped`), so a manual delete of it is refused too rather than only warned about: a sync answers the question cheaply, and a second DELETE could only add to the uncertainty. The 24 h budget counts each media item once, at the largest size logged for it, so an item sent again after a sync is never charged twice.
49. **Dry run reports an item once, not once per list.** An item due on several lists is reported as "would delete" once: in dry run it counts as already reported when any of its due lists logged a `dry_run_delete` for it with that list's current deletion date, and the dry-run budget counts it once (decision 48). A real run deletes it once, and the dry run must show what a real run would do (decision 34). Refines decision 36's "once per deletion date", which was per list.
50. **The re-check needs every source the rules read.** Corrects decision 40: "one enabled source is enough" is wrong for rules that read the disabled one (with Plex disabled, `plex.viewCount isEmpty` stays as cached or empty, so an item watched since the sync would still be deleted). The sources come from the field registry (`ruleSources`): rules with `plex.*` fields need Plex and rules with `tautulli.*` fields need Tautulli, for every item, including items only in Sonarr/Radarr (with Plex disabled a sync makes every item arr_only with empty Plex fields). `watch.*` fields need at least one source, and also need Tautulli when the item has Tautulli data from an earlier sync, since Plex alone only sees the token owner's plays. `watch.*` does not need both: a setup that never had Tautulli is judged on Plex alone, as its syncs are. An item is refused (`skipped`) otherwise. Items in Plex are still refused when both are disabled, whatever the rules read.
51. **"Result unknown" deletes are notified on their own.** Each item in an "items deleted" notification carries its delete outcome. A message is sent when anything was deleted (or would be, in dry run) or was sent without a clear result. Result-unknown items are listed apart, with "result unknown" in the Discord text and under `data.unconfirmed` in webhook bodies, never as deleted and never under "skipped or failed" (`data.notDeleted`, now only clear refusals). A run whose only DELETE timed out sends "1 delete sent automatically without a clear result". Extends decisions 38 and 43.
52. **The end-of-run re-evaluation follows the items.** The auto-delete job records which media items the re-check updated in the cache, and at the end re-evaluates every enabled list holding one of them (any status except deleted), not only the lists whose re-check saw the change. A fallback list (decision 46) sees the cache already updated by the first list, so before this it was never re-evaluated and a watched item stayed on it until its next evaluation. Lists disabled or deleted during the run are not re-evaluated and send no "items added" (decisions 42, 44).
53. **The sync job holds the media lock until its result is recorded.** Before, `runSync` released the lock before the list evaluation and the `job_run` status update, so an auto-delete queued on the lock woke up, saw the sync still `running` and paused, and the sync's own follow-up auto-delete was skipped because the queued one was still running: due items waited an hour. Now `runJob` can hold a lock for the whole run (`RunJobOptions.lock`), and the sync job uses it: fetch, cache write, list evaluation and the success/failure row all happen under the lock, so whoever gets the lock next sees the finished result (forced and failed syncs still pause auto-delete, decision 33). Notifications are deferred (`defer`) until after the result is recorded and the lock released, so a slow or failing webhook never holds the lock or fails the job (decision 38); their warnings are added to the finished run's stats. The auto-delete job reads the current time once it holds the lock, not when it was queued. Chosen over teaching the pause check to ignore a sync that had released the lock: that check could not tell a sync that just failed or was forced from one that succeeded, since its result is only known once it is recorded.
54. **Watch history needs Plex.** Corrects decision 50, which let `tautulli.*` and `watch.*` rules be re-checked with Plex disabled and Tautulli enabled. Tautulli rows are matched to items only through their Plex ratingKey, so with Plex disabled a sync makes every item arr_only, with no ratingKey and no watch data from either source, and the re-check has nothing to ask Tautulli: a `watch.lastWatched isEmpty` rule then matched watched items. Rules with `tautulli.*` or `watch.*` fields now need Plex enabled (and `tautulli.*` still needs Tautulli); otherwise the item is refused (`skipped`). Rules on `arr.*` and `media.*` only are unaffected, and so are Plex-only setups. The shrink check (decision 25) deliberately does not treat "Plex was disabled and every item lost its watch data" as suspicious: disabling a service is the user's choice and its sources are not compared, and with this rule the emptied watch data can no longer drive an automatic delete. Items still join lists on the empty data and wait there; a manual delete shows them to the user first, and re-enabling Plex restores the data at the next sync.
55. **"Since the last sync" means since it started fetching.** Corrects decision 48 (and the shrink check's "deleted since the last sync", decision 25). A sync job's run row is written before it waits for the media lock, so a DELETE that timed out while the sync waited behind it had a later timestamp than the sync's `startedAt`: the sync fetched after the DELETE and showed the item still there, yet the item stayed refused until one more sync. The sync now records `fetchStartedAt` in its stats, taken once it holds the lock (decision 53 keeps the lock until the result is recorded, so no delete lands between that moment and the fetch). Result-unknown checks and `deletedSince` count log rows strictly after it; a row in the same millisecond was written before the sync took the lock. Stats from before the field fall back to `startedAt`. Stored in the stats rather than a column: it is only read for the last successful sync, and the stats already carry the shrink check's per-source counts.
56. **A follow-up run is skipped when the job already ran after this one.** Refines decision 53. The sync job's notifications are deferred until after its result is recorded and the lock released, so an auto-delete queued behind the sync could run and finish while a slow "items added" webhook was still pending; when it resolved, auto-delete was no longer running and the sync started it a second time, which could re-send a DELETE that had just been `rejected`. `then` is now skipped when the next job has a run that finished at or after this run's result was recorded. That comparison is only sound if both record their result under the media lock, so the auto-delete job now holds the lock until its result is recorded too (`holdsMediaLock`) and defers its notifications. That also fixes the converse: a slow webhook after auto-delete no longer keeps its run `running`, so a sync finishing meanwhile starts its follow-up instead of skipping it. A tie in the same millisecond counts as "already ran": a skipped follow-up waits at most an hour. A `rejected` item (a clear 3xx/4xx answer) is deliberately not held back across runs the way result-unknown items are (decision 48): nothing was deleted, no sync can settle the question since the item is still there either way, and the cause may be temporary (a 409 or 429). It is still never sent twice in one run (decision 47) and is retried at the next hourly run at the earliest, each time with its own attempt row and outcome, as every DELETE sent must be logged (decision 36's dedup only covers refusals before any request).
57. **A rejected DELETE makes a manual delete a real run.** Restores decision 43: a manual delete reports `dryRun: true` only when no real DELETE went out, but a DELETE that Sonarr/Radarr clearly refused (`rejected`, decision 47) was not counted as sent, so a batch whose first DELETE got a 409 and whose remaining items ran after dry run was turned on was reported as a dry run. `deleted`, `unknown` and `rejected` all count as sent.

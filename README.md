# ariadne

A content workflow dashboard for The Nomadic Sweethearts: it syncs videos in from YouTube, then tracks the things
Studio doesn't give you an API for — title and thumbnail A/B test results, targeted keywords and their search
volume, tracking/deep links, and saved DM automation messages.
Win: a searchable place to track every video, what titles/thumbnails were tested on it and how those tests went,
what keywords it's targeting, its tracking links, and its DM automation messages.

Built on Cloudflare Workers + D1 + Pages. Cost: $0 on the free tier.

## Stack

| Layer | Tool |
|---|---|
| Backend | Cloudflare Workers (TypeScript + Hono) |
| Database | Cloudflare D1 (SQLite) |
| Frontend | Vanilla HTML/CSS/JS |
| Tests | Vitest + `@cloudflare/vitest-pool-workers` |

## Data model

```
youtube_videos           links                     messages
┌───────────────┐        ┌───────────────┐         ┌───────────────┐
│ video_id      │───┐    │ id            │         │ id            │
│ title         │   │    │ content_id  ──┼───┐     │ content_id  ──┼───┐
│ source_url    │   ├───▶│ type          │   │     │ platform      │   │
│ publish_date  │   │    │ label         │   │     │ trigger_word  │   │
│ status        │   │    │ url           │   │     │ message_body  │   │
│ video_type    │   │    │ created_at    │   │     │ created_at    │   │
│ created_at    │   │    └───────────────┘   │     └───────────────┘   │
│               │   │                        │                        │
│               │   │    keywords            │      tests             │      test_variants
│               │   │    ┌───────────────┐   │      ┌───────────────┐ │      ┌───────────────┐
│               │   │    │ id            │   │      │ id            │ │      │ id            │
│               │   ├───▶│ content_id  ──┼───┤      │ content_id  ──┼─┤      │ test_id     ──┼──┐
│               │   │    │ keyword       │   │      │ test_type     │ │      │ value         │  │
│               │   │    │ weighted_score│   │      │ status        │ │      │ watch_time_...│  │
│               │   │    │ search_volume │   │      │ start_date    │ │      │ created_at    │  │
│               │   │    │ created_at    │   │      │ end_date      │ │      └───────────────┘  │
│               │   │    └───────────────┘   │      │ notes         │◀┼──────────────────────────┘
│               │   │                        │      │ created_at    │
└───────────────┘   └────────────────────────┴──────└───────────────┘
                          (ON DELETE CASCADE: deleting a video row removes its links, messages,
                           keywords, and tests; deleting a test removes its variants too)
```

`video_id` is YouTube's own video ID (e.g. `Xnk2Budn0zA`) and is the table's primary key — there's no separate auto-incrementing surrogate ID. It's what the frontend uses directly in URLs (`/content?id=Xnk2Budn0zA`) and what `links.content_id`/`messages.content_id`/`keywords.content_id`/`tests.content_id` reference.

`content_changelog` (not drawn above) holds auto-detected live title/thumbnail changes, written by the YouTube sync. Thumbnail changes are detected by hashing the image bytes, not by comparing `thumbnail_url` — YouTube keeps the same URL when a thumbnail is replaced. `video_thumbnails` stores each video's latest image hash plus a small snapshot (data URL), since the old image vanishes from YouTube's CDN once it's replaced; a thumbnail changelog row's `old_value`/`new_value` are those snapshots.

Every table also has a `user_id` column (not drawn), and every query filters on it. `src/tenant.ts` decides who the current user is; until sign-in exists that is always `'dalton'`. A database created before this column existed needs `npx wrangler d1 execute ariadne --local --file=scripts/c1-tenancy.sql` once.

`tests.test_type` is `'title'` or `'thumbnail'` — both currently share the `tests`/`test_variants` tables, with `test_variants.value` holding either the title text or a base64 thumbnail image depending on type. `tests.status` is `'conclusive'` or `'inconclusive'`; a test with no `end_date` yet is treated as still running by the UI.

## API endpoints

| Method | Path | What it's for |
|---|---|---|
| `GET` | `/api/content` | List every video, newest-to-oldest by publish date, with latest test status per type and `test_titles` (all title-test variants, for search) — powers the dashboard view |
| `GET` | `/api/content/:id` | Fetch one video (looked up by `video_id`) along with its links, messages, keywords, title/thumbnail tests (with variants), and `changelog` (detected changes, newest first) — powers the detail view |
| `PUT` | `/api/content/:id` | Update a video's fields (e.g. mark it `live` once published) |
| `DELETE` | `/api/content/:id` | Delete a video — cascades to delete its links, messages, keywords, and tests |
| `POST` | `/api/content/:id/links` | Attach a link to a content piece (CreatorURLs tracking link, affiliate link, etc.) |
| `PUT` | `/api/links/:id` | Edit an existing link |
| `DELETE` | `/api/links/:id` | Remove a single link |
| `POST` | `/api/content/:id/messages` | Save a DM automation message for a content piece (per platform/trigger word) |
| `DELETE` | `/api/messages/:id` | Remove a single message |
| `POST` | `/api/content/:id/keywords` | Track a targeted keyword, with its TubeBuddy weighted score and search volume |
| `DELETE` | `/api/keywords/:id` | Remove a single keyword |
| `POST` | `/api/content/:id/tests` | Log a title or thumbnail A/B test with its variants (title tests need ≥2 variants, thumbnail tests need ≥1) |
| `PUT` | `/api/tests/:id` | Update a test's status/dates/notes and replace its variants wholesale |
| `DELETE` | `/api/tests/:id` | Remove a test — cascades to delete its variants |
| `POST` | `/api/sync/youtube` | Pulls recent uploads from the channel's uploads playlist into `youtube_videos` (re-checks 16 stored videos per run; also runs on a daily cron) |
| `GET` | `/api/plans` | List video plans in running order; `?q=` searches, `?status=` filters (archived is left out unless asked for, `all` includes it) |
| `POST` | `/api/plans` | Create a plan or idea from a template |
| `GET` | `/api/plans/:id` | Fetch one plan with its document, title variants, keywords and thumbnail concept details (no images) |
| `PUT` / `DELETE` | `/api/plans/:id` | Update a plan's columns / delete it |
| `POST` | `/api/plans/:id/move` | Reorder: `{before_id}` or `{after_id}` |
| `POST` | `/api/plans/:id/duplicate` | Copy a plan as a new, unpublished one |

The Vlog Planner page is `/plans`. Its tables (`videos`, `plan_*`) are separate from the ones drawn above; `videos.youtube_video_id` will link a plan to its published video. A database created before the planner needs `npx wrangler d1 execute ariadne --local --file=scripts/p1-planner.sql`.

Planned, not yet implemented:

| Method | Path | What it's for |
|---|---|---|
| `POST` | `/api/generate-message` | Calls Gemini with content + link details, returns 3 DM message options to choose from |

### Request flow

```
                         ┌──────────────────┐
   Browser (Pages) ─────▶│  Worker (Hono)   │─────▶  D1 (youtube_videos/links/messages/keywords/tests)
                         └──────────────────┘
                                  │
                                  ├──▶ YouTube Data API (channel sync)
                                  └──▶ Gemini API        (DM message generation)
```

## Development

```bash
npm install
npm run dev      # local dev server (wrangler dev)
npm test         # run the test suite (vitest, local D1 via Miniflare)
npm run deploy   # deploy to Cloudflare
```

Apply the schema to a fresh D1 database with:

```bash
npx wrangler d1 execute ariadne --file=schema.sql          # local
npx wrangler d1 execute ariadne --remote --file=schema.sql # production
```

## Added in the P2-C3 round

| Page | What it is |
|---|---|
| `/plan?id=…` | Plan editor (tabs), `&view=field` for the phone view |
| `/test-log` | Log title and thumbnail test results |
| `/ctr-health` | Videos ranked by missed clicks |
| `/login`, `/account` | Google sign-in, off until configured |

| Endpoint | What it does |
|---|---|
| `PUT /api/plans/:id/doc`, `PATCH /api/plans/:id/checks` | Save the plan document and ticks |
| `/api/plans/:id/titles`, `/keywords`, `/thumbnails` | Create, update, delete packaging parts |
| `GET /api/plans/:id/field-sheet`, `POST …/field-sheet/import` | Offline field sheet |
| `GET/POST/DELETE /api/plans/:id/link`, `POST …/promote-test` | Link a plan to a published video |
| `GET/POST /api/test-log`, `POST /api/test-log/import` | Test log |
| `GET /api/ctr-health`, `PUT/DELETE /api/ctr-health/dismissed/:videoId` | CTR Health |
| `GET /api/connectivity` | Offline check; Sync returns 503 when YouTube is unreachable |
| `/auth/*`, `/api/account*` | Sign-in and analytics (see `docs/testing/05-c2-oauth.md`) |

Upgrade an existing local database with the scripts listed in `docs/testing/00-start-here.md`.
Import markdown plans with `node scripts/import-plans.mjs <folder>` (dry run; add `--apply` to create).

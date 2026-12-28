# Testing: batched YouTube sync

## What changes for you

Workers Free allows 50 outside requests per run
([Cloudflare limits](https://developers.cloudflare.com/workers/platform/limits/#subrequests); redirect hops count,
database queries have their own limit of 1,000). The old sync needed two or three per stored video, so about 110
videos could never have synced once deployed.

Now each run checks **16 videos** for changes, the ones checked longest ago first. New uploads are still picked up
on every run, and title changes on the 10 most recent uploads are still caught on every run.

| Full pass over about 110 videos | Time |
| --- | --- |
| Old weekly schedule, if left alone | 7 runs = 7 weeks |
| **New daily schedule (in this change)** | 7 runs = **7 days** |
| Clicking Sync repeatedly | 7 clicks |

So two things you would notice:

- **The schedule is now daily** (20:00 UTC), not weekly. This keeps old videos re-checked about as often as before,
  and new uploads now appear within a day. It only takes effect once deployed.
- **One click of Sync no longer re-checks every video.** The dashboard says how many it checked. The button itself
  is otherwise unchanged.

## Setup

- [ ] In `/Users/daltongraff/Desktop/Projects/ariadne`, back up the local database: `cp -R .wrangler .wrangler.bak`
- [ ] `git fetch origin`
- [ ] `git switch --detach origin/fix/sync-batching`
- [ ] `npx wrangler d1 execute ariadne --local --file=scripts/p1-planner.sql` (safe to re-run; this branch sits on
      the planner branch). If your database is older than multi-tenancy, follow `docs/testing/01-c1-p1-planner.md`
      first.
- [ ] `npx wrangler d1 execute ariadne --local --file=scripts/sync-batching.sql` (safe to re-run)
- [ ] `npm run dev`, then open http://localhost:8787

Clicking Sync here calls the real YouTube API with the key in your `.dev.vars`, as it always has locally.

To see which videos have been checked, in a second terminal:

```
npx wrangler d1 execute ariadne --local --command="SELECT COUNT(*), MIN(checked_at), MAX(checked_at) FROM video_sync_checks"
```

## Steps

- [ ] Click **Sync**. It finishes without an error and the line under the nav ends with
      "Checked 16 of N videos for changes; click Sync again to check more."
- [ ] Run the command above. The count is 16.
- [ ] Click **Sync** again. The count is 32.
- [ ] Keep clicking until the count reaches N (7 clicks in total for about 110). After that, `MIN(checked_at)`
      moves forward with each click, which shows the rotation has started over.
- [ ] Open a regular video and a Short. Their links still point to `/watch?v=` and `/shorts/` respectively, and
      each is still listed under the right **Videos** / **Shorts** tab. (How Shorts are told apart changed to use
      one request instead of two, so please check this one.)
- [ ] Optional, change detection on an old video: change the title of an older video in YouTube Studio, then click
      Sync until that video's turn comes (at most 7 clicks). Its **Change History** tab shows old and new. Change it
      back afterwards.
- [ ] Narrow the window to phone width (375px) and click Sync. The longer message wraps without sideways scrolling.
- [ ] Error case: turn off Wi-Fi and click Sync. The line says "Sync failed: ..." and the button becomes usable
      again. The checked count does not change.

When you are done: `git switch main`. The new table is harmless to older code.

## Not verified

- Nothing was run against a deployed Worker, so the 50-request limit itself was never enforced. A test counts the
  requests in the worst case: 45 of 50.
- **The 10 ms CPU limit on Workers Free** could not be measured locally. The sync now only encodes a thumbnail when
  it has to be stored, which removes most of the work, but watch the first few deployed runs for "exceeded CPU"
  errors. If they appear, lower `RECLASSIFY_BATCH_SIZE` in `src/youtube.ts`.
- The real YouTube API was not called. One manual request to a public `/shorts/` address confirmed YouTube still
  answers a regular video with a redirect to `/watch`.
- The dashboard message was checked in a browser with a made-up sync response.

## Choices to confirm

- Daily schedule rather than weekly. To stay weekly, revert the line in `wrangler.toml` and accept a 7 week pass.
- Batch size 16: the smallest that still covers 112 videos in 7 runs, leaving 5 requests spare. Above 112 videos a
  full pass takes 8 days or more.
- Sync checks one batch per click. It could instead keep calling until every video is checked; say if you want that.
- The limit is per run, not per creator. Once more than one creator exists (C2), the scheduled run will need to
  split them across runs.

# Testing C3: CTR Health

Branch `feat/c3-ctr-health` (built on `feat/c2-oauth`).

A new page that ranks videos by **missed clicks**: impressions × (channel average CTR − video CTR). You have
no real impression data yet, so these steps use a script of **made-up sample data** that you remove at the end.

## Setup

From `/Users/daltongraff/Desktop/Projects/ariadne`:

```bash
cp -R .wrangler .wrangler-backup-before-c3     # back up your local database first: this changes the schema
git fetch origin
git switch --detach origin/feat/c3-ctr-health
npx wrangler d1 execute ariadne --local --file=scripts/c3-ctr-health.sql
npx wrangler d1 execute ariadne --local --file=scripts/c3-sample-data.sql
npm run dev
```

If your local database has never had the earlier upgrades, run these before the two above:
`scripts/c1-tenancy.sql` (once only), `scripts/p1-planner.sql`, `scripts/c2-oauth.sql`.

Open http://localhost:8787/ctr-health.

- The sample rows all start with `SAMPLE:` and have grey thumbnails. They also show up on the Videos page
  until you clean up. **Don't press Sync while they are loaded.**
- **Never** add `--remote` to any of these commands.
- If you have sign-in switched on, the sample data belongs to the owner account, so sign in as the owner.
- If you already have real impression data, it is mixed into the average and the numbers below will differ.

## 1. The ranking

- [ ] The top bar has a **CTR Health** link, on this page and on Videos, a video page and Planner.
- [ ] With the defaults (Last 28 days, Videos and Shorts, 1000), the summary says **Channel average CTR 4.2%**,
      data for 28 of 28 days, 1 video under 1,000 impressions hidden, and 1 video with no impression data
      (more if you have real videos).
- [ ] Eight videos are listed. #1 is **Lighthouse road trip** (about 527 missed clicks, CTR 2.1%,
      25,200 impressions), then **Camping in the rain**, then **Lobster roll taste test** (marked Short).
- [ ] The first three say **▼▼ Well below average** with a solid red edge. **Ferry day** says
      **▼ Slightly below average** with a dashed yellow edge. The rest say **✓ At or above average** with a
      dotted green edge and show "clicks above average".
- [ ] **Night market food crawl** shows "no data" (not 0) for view duration, watch hours and subscribers.
- [ ] **Van breakfast** says "No views or watch time synced yet".

## 2. The "i" tips

Hover (or tap) each "i". The text appears along the bottom of the window.

- [ ] Next to the **CTR Health** heading: what missed clicks means and where to start.
- [ ] Next to **Channel average CTR**: how the average is worked out.
- [ ] After the colour key: what "well below" and "slightly below" mean.
- [ ] Next to **CTR and view duration**: what to do when CTR is low but viewers stay.

## 3. Filters

- [ ] **Content > Shorts** shows only Lobster roll and Van breakfast. The channel average stays 4.2%.
- [ ] **Content > Videos** shows no Shorts. Set it back to Videos and Shorts.
- [ ] **Min. impressions** `10000` (press Tab): only the larger videos remain and the summary counts the hidden
      ones. `0`: **Barely shown video** appears.
- [ ] `999999`: "No videos match these filters. Try a lower minimum impressions." Set it back to `1000`.
- [ ] **Period > Last 90 days**: the average changes to about 4.5% and the dates change.
- [ ] **Period > Custom dates**: two date boxes appear, filled with the range you were looking at. Change them
      and the list follows.
- [ ] Put **From** after **To**: a red message says the start date is after the end date.
- [ ] Set both dates to next month: "No impression data between these dates."

## 4. Dismiss and drill down

- [ ] Choose **Last 28 days**. Click **Dismiss** on Lighthouse road trip. It disappears, the numbering restarts
      from the next video, and the summary says 1 video dismissed and hidden.
- [ ] Reload the page. It is still hidden.
- [ ] Tick **Show dismissed**: it is back, faded, marked **Dismissed**. Click **Restore**.
- [ ] Click a video's title or thumbnail: its video page opens. Back returns to CTR Health.
- [ ] Stop `npm run dev`, then click **Dismiss**: a red "Could not save" message appears and nothing changes.
      Start it again.

## 5. Phone width

In your browser's developer tools, set the width to 375px.

- [ ] No sideways scrolling. Missed clicks and Dismiss sit under each video, and long titles wrap.
- [ ] The top bar stays readable on Videos (with the Sync button), Planner and CTR Health.
- [ ] Tapping an "i" shows its tip fully on screen.

## Clean up

```bash
npx wrangler d1 execute ariadne --local --file=scripts/c3-sample-data-cleanup.sql
```

- [ ] Reload: with no real analytics, CTR Health says "No impression data yet...", and the `SAMPLE:` videos
      are gone from the Videos page.

The empty `ctr_dismissed` table stays, which is harmless.

## Not verified

- Nothing has been run against real YouTube data: only the sample script and test data.
- The browser checks were done in the built-in browser with emulated phone width, not on a real phone, and not
  with sign-in switched on (where the top bar also has an Account link).
- "Could not save" (step 4) was not tried in the browser.
- Keyboard-only and screen reader use were not tried.

## Choices to confirm

The plan did not specify these:

1. **Well below** = CTR under 80% of the channel average. Anything else below average is "slightly below".
2. **Minimum impressions** defaults to 1,000, and the period to the last 28 days, counted back from the newest
   day with data (not from today).
3. **Channel average** = all clicks ÷ all impressions in the chosen dates, Shorts included, whatever the other
   filters say.
4. **Views, view duration, watch hours and subscribers** come from the latest 28-day snapshot, so they do not
   follow the date filter. Each row says which dates they cover.
5. **Dismissed** videos are hidden until you tick the box, stay dismissed until you restore them, and survive
   disconnecting YouTube.
6. The video page itself does not show these analytics numbers yet; drill-down opens it as it is today.

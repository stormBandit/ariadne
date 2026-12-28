# Testing: P4 lifecycle link (Publish tab, sync hook, promote to test)

Stacked on the P2 foundation PR (`feat/p2-foundation`): merge that one first.

## Setup
No database changes, so there is nothing to migrate.
```bash
cd /Users/daltongraff/Desktop/Projects/ariadne
```
```bash
git fetch origin
```
```bash
git switch --detach origin/feat/p4-link
```
Add two made-up videos to your **local** database (they are removed at the end):
```bash
npx wrangler d1 execute ariadne --local --command "INSERT OR IGNORE INTO youtube_videos (video_id,title,status,publish_date,video_type) VALUES ('sample-harbour','Sample harbour day','live','2026-05-04T18:00:00Z','video'),('sample-draft','Sample draft cut','draft','2026-05-06T18:00:00Z','video')"
```
```bash
npm run dev
```
Open http://localhost:8787/plans.

## Make a plan to publish
- [ ] **Create Plan**, title `Sample harbour day`. Open it. On **Overview** set status **Editing** and target
      post date 1 May 2026.
- [ ] The Packaging tab is a separate PR, so add two test titles from the console (Cmd+Option+J):
```js
for (const text of ['Sample title one', 'Sample title two'])
  await Planner.request('POST', '/titles', { text, is_test_candidate: true });
await Planner.reload();
```

## Linking
- [ ] Click **Publish**. "Sample harbour day ... title matches" is first in the list. Both test buttons are greyed out.
- [ ] Type `draft` in the filter box. Only the draft video is left. Type `zzz`: **Link video** greys out. Clear it.
- [ ] Choose "Sample harbour day" and press **Link video**. The badge says **LIVE**, the live date is 4 May 2026 and
      Schedule says **3 days late**.
- [ ] **Open video page** goes to that video. Go back.
- [ ] Change the actual live date to 30 April. Schedule says **1 day early**. The target date has not changed.
- [ ] Make a second plan and open its Publish tab. "Sample harbour day" is not offered.

## Tests from the plan
- [ ] Press **Create title test**. It says the test was created, and lists it as "2 variants, in progress".
- [ ] Press it again. It says that test is already on the video.
- [ ] Open the video page. The test is there with both titles. The Videos list shows **In Progress** for it.
- [ ] **Thumbnail test** stays greyed out and says to flag a concept with an image. Once the Packaging tab is
      merged, flag a concept with an image there and check the button creates a test with that picture.

## Unlink and not-yet-public videos
- [ ] Press **Unlink**, then **Cancel**: nothing changes. Press it again and confirm. Status is **Editing**, the live
      date is gone, the target date is still there. The test is still on the video.
- [ ] Link "Sample draft cut". Status is **Scheduled** and there is no live date.
- [ ] Make the sample video public, then refresh the plan:
```bash
npx wrangler d1 execute ariadne --local --command "UPDATE youtube_videos SET status='live' WHERE video_id='sample-draft'"
```
- [ ] It says the video is public but the plan is not marked live. Press **Mark as live**. It goes **LIVE**, dated 6 May.

## Phone width
- [ ] At phone width, the video picker, the plan vs actual list and the buttons stack, with no sideways scroll.

## Automatic linking on sync (only with a real upload)
This needs a video that is new to your local database, so try it when you next have an upload:
- [ ] Before syncing, have a plan in **Editing** or **Scheduled** whose working title is exactly the video's title
      (capitals don't matter).
- [ ] Press **Sync** on the Videos page. The plan is now Live (or Scheduled) and linked.

## Clean up
Delete the sample plans in the planner, then:
```bash
npx wrangler d1 execute ariadne --local --command "DELETE FROM test_variants WHERE test_id IN (SELECT id FROM tests WHERE content_id LIKE 'sample-%'); DELETE FROM tests WHERE content_id LIKE 'sample-%'; DELETE FROM youtube_videos WHERE video_id IN ('sample-harbour','sample-draft')"
```

## Not verified by the agent
- A real YouTube sync. The automatic link is covered by tests with mocked YouTube responses.
- A real phone, Safari or Firefox. Phone width was a 375px emulation.
- Changing the actual live date and creating a thumbnail test with a real photo, by hand in the browser.

## Choices made where the spec was silent (please confirm)
- Automatic linking compares the **working title** only, not the A/B title variants. If two plans match, a
  Scheduled one wins, then the earliest in the running order. A Short with the same title would also match.
- A video that is not public makes the plan **Scheduled** with no live date. It does not turn Live by itself
  later; use **Mark as live**.
- The live date is the UTC date of the publish time, so an evening upload in Canada can show the next day. You can
  edit it.
- Unlinking a Live plan returns it to Editing and clears the live date.
- A test made from a plan starts today, as "in progress". The same set of variants can't be added twice.

# Testing: C3 test log (import and fast logging of test results)

Depends on the C1 + P1 PR (`phase/c1-p1-planner`): merge that one first.

## Setup
This adds two columns to the `tests` table, so back up your local database first.
```bash
cd /Users/daltongraff/Desktop/Projects/ariadne
```
```bash
cp -R .wrangler ".wrangler.backup-$(date +%Y%m%d-%H%M%S)"
```
```bash
git fetch origin
```
```bash
git switch --detach origin/feat/c3-test-import
```
Run this once. Running it again stops with `duplicate column name` and changes nothing, which is fine.
```bash
npx wrangler d1 execute ariadne --local --file=scripts/c3-test-import.sql
```
```bash
npm run dev
```
Open http://localhost:8787/test-log. Adding made-up results to real videos is fine for testing; step 5 removes them.

## 1. The page
- [ ] **Test log** appears in the nav on Videos, Planner and a video page, and opens the new page.
- [ ] Tests you logged earlier on video pages are listed under **Logged tests**, marked "Source not recorded".

## 2. Log one result
- [ ] Pick a video, leave Type **Title** and Source **YouTube Test & Compare**. Enter `A quiet drive` with score `40`
      and `7 stops you NEED?` with score `60`. In "Why did the winner win?" type `number, urgency`. Press **Save result**.
- [ ] "Saved." appears, the option boxes clear, and video, type, source and date stay selected.
- [ ] The test is listed with a tick on the second title and a **Winner** badge.
- [ ] **What wins on my channel** counts it, including "Has a number: won 1 of 1" and your two reasons.
- [ ] Log another with both scores `50`. It shows **No clear winner**.
- [ ] Log one with unequal scores and Result **Performed same**. It also shows **No clear winner**.
- [ ] Press **Save result** with no video chosen. Your browser asks you to pick one.
- [ ] Pick a video, fill in only one option and save. You see "at least 2 options are required".
- [ ] Enter a score of `150`. It is refused.
- [ ] Press **+ Add option** and log a three-way thumbnail test, describing each thumbnail in words.

## 3. Bulk paste
Open **Bulk paste**. Replace `Your Video Title` with the exact title (or the ID) of one of your videos.
```
Your Video Title,title,,2026-03-01,,,"Slow, scenic drive",41,New title,59
Your Video Title,thumbnail,thumbnailtest,2026-03-02,,face close-up; big text,wide shot,3.1,close-up,4.8
```
- [ ] **Import** is greyed out until you press **Check**.
- [ ] **Check** lists both lines with what will be saved. Nothing appears in Logged tests yet.
- [ ] **Import** adds both. The comma in "Slow, scenic drive" stays inside one title.
- [ ] Paste the same lines again and press **Check**. Both say "already logged".
- [ ] Add a line starting `no such video,title,,,,,a,1,b,2`. That line turns red and nothing can be imported.
- [ ] Copy a few cells from a spreadsheet in the same column order, paste and **Check**. It reads them.

## 4. Elsewhere in the app
- [ ] Open the video you logged against, **Testing** tab. The tests are there. A described thumbnail shows as text,
      not a broken image.
- [ ] Press **Edit** on that thumbnail test, then save without changes. The descriptions and scores are kept, and on
      the test log its source and reasons are still there.
- [ ] A thumbnail test with real images still shows the images.

## 5. Delete and mobile
- [ ] Press **Delete** on a test log entry. You are asked to confirm; the entry and its counts disappear.
- [ ] Narrow the window to phone width (about 375px). Nothing scrolls sideways and you can log a result.

## Not verified
- A real iPhone or Android (375px was emulated in a desktop browser).
- Pasting from a real spreadsheet app (tab-separated text is covered by an automated test only).
- Real exports from ThumbnailTest, TubeBuddy or vidIQ. There is no file format import: you arrange the columns yourself.
- The upgrade script was run against a fresh copy of the old schema, not your database.

## Choices to confirm
- The winner is the single highest score. A tie, no scores, "Performed same" or "Inconclusive" means no winner.
  You can't mark a winner without scores.
- The first option is treated as the original ("The original won x of y"). This also applies to older tests.
- A blank end date is saved as today. Tests with no end date (added on a video page) are not counted.
- Title patterns are worked out automatically, and only compare tests where some options had the pattern and some
  didn't. Thumbnails can't be analysed automatically, so they rely on the reasons you type.
- Sources: YouTube, ThumbnailTest, TubeBuddy, vidIQ, Other.
- Bulk paste is all-or-nothing, up to 100 lines.

## Left out
Screenshot upload, image upload on this page (use the video page), editing from this page (use the video page, which
can't yet edit source or reasons), combined title-plus-thumbnail tests (log them as two), filtering the roll-up, and
logging against videos that haven't been synced.

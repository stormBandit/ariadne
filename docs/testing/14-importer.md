# Testing: P4 one-time importer (markdown plans and video review tracker)

Stacked on the P2 foundation PR (`feat/p2-foundation`): merge that one first.

`scripts/import-plans.mjs` reads a folder of `*_Vlog_Plan.md` files and `Video_Review_Tracker.md` and creates
planner records through the app on your own computer. Without `--apply` it only prints what it would do.

## Setup
No new tables. It does add records to your local database, so back that up first (with `npm run dev` stopped).
```bash
cd /Users/daltongraff/Desktop/Projects/ariadne
```
```bash
cp -R .wrangler .wrangler.before-import
```
```bash
git fetch origin
```
```bash
git switch --detach origin/feat/p4-importer
```
If this database has never had the planner tables:
```bash
npx wrangler d1 execute ariadne --local --file=scripts/p1-planner.sql
```
```bash
npm run dev
```
Leave that running and use a second terminal for the rest. To undo an import, stop the server, delete
`.wrangler` and rename `.wrangler.before-import` back.

## Try it on the made-up files first
- [ ] `node scripts/import-plans.mjs scripts/fixtures/importer`
      It lists 5 records, says the template file is not imported, and ends with "Nothing was changed".
- [ ] Open http://localhost:8787/plans. Nothing new is there.
- [ ] Add `--apply`. It says `5 created, 0 skipped, 0 failed`.
- [ ] Run the same command again. It says `0 created, 5 skipped`, and the list has no duplicates.
- [ ] Rename "Lantern Cove Vlog" in the app, run it again. It is still skipped, not created a second time.
- [ ] Open that plan. Target length 12, the one-line idea, both storylines and the audience note are filled in.
- [ ] Under **Live** on the list, "Kite Failure" has the date Jan 10, 2025.
- [ ] Delete the five made-up records.

## Then your real folder
- [ ] `node scripts/import-plans.mjs ~/Claude/Projects/YouTube`
      Read the list. Under each plan, "note:" says what it could not work out and "no field for:" names the
      headings no screen will show.
- [ ] Check the dates and titles of the published videos against the tracker.
- [ ] Add `--apply`. It says how many were created and `0 failed`.
- [ ] Run it again. Everything is skipped.
- [ ] Spot-check two or three plans against their files. Overview works on this branch. The other tabs need their
      own PRs. Once those are merged, check sections, shots, hook beats, titles, keywords and thumbnails, and the
      "Review notes" section on a published video.
- [ ] Fix each plan's status. Plan files do not say whether a video is finished, so most arrive as **Planning**.
      The tracker's upcoming video arrives as **Scheduled** even if it has been published since.
- [ ] Narrow the window to phone width on an imported plan. Nothing scrolls sideways.

## Errors
- [ ] `node scripts/import-plans.mjs scripts/fixtures/importer --url https://example.com --apply`
      It refuses, because only localhost is allowed.
- [ ] Stop `npm run dev` and run with `--apply`. It says it could not reach the app.
- [ ] Without `--apply` and with the server stopped, the dry run still prints, and says existing records were not
      checked.

## Not verified by the agent
- The tabs that show sections, packaging and the hook (other PRs). The data was checked through the API, and the
  Overview tab in a browser at desktop and 375px width.
- Every line of every real plan landing in the best place. The parsing is pattern matching; spot-check it.
- A server started with `wrangler dev --remote` also answers on localhost and would write to the live database.
  Do not run the importer against one.

## What the planner has no field for
- Verified facts, logistics, filming notes and other extra headings. The whole source file is kept with each
  imported record (`import_source` in the plan document) so nothing is lost, but no screen shows it.
- A section's notes (beats, logistics, directions) become talking points.
- A thumbnail concept only has its overlay text. The text quoted in the file is used, otherwise the whole line.
- Shots wanted for the thumbnail that belong to no segment go in a last section called "Thumbnail frames".
- Review notes: there is no field for them, so they are talking points in a "Review notes" section.

## Choices made where the spec was silent (please confirm)
- Review notes in a section, as above.
- A target length given as a range becomes the middle of it.
- A shot list is split into one checkbox per comma or sentence, so a few may need merging.
- Location, region and the disclosure flag are left empty. They are not reliably stated.
- A record is skipped if an earlier import made it, or a plan with the same title and live date already exists.
  Re-running never updates a record. To re-import one, delete it first.

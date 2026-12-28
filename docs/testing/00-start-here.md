# Testing: start here

## Quickest route: try everything at once
The `integration/all` branch has all 16 pieces merged.

```bash
cd /Users/daltongraff/Desktop/Projects/ariadne
```
Back up your local database first:
```bash
cp -R .wrangler .wrangler-backup-before-testing
```
```bash
git fetch origin
```
```bash
git switch --detach origin/integration/all
```
Upgrade the database, once each, in this order (assumes C1 and P1 are already applied, as they are in your main folder):
```bash
npx wrangler d1 execute ariadne --local --file=scripts/sync-batching.sql
```
```bash
npx wrangler d1 execute ariadne --local --file=scripts/c3-test-import.sql
```
```bash
npx wrangler d1 execute ariadne --local --file=scripts/c2-oauth.sql
```
```bash
npx wrangler d1 execute ariadne --local --file=scripts/c3-ctr-health.sql
```
```bash
npm run dev
```
Running `c3-test-import.sql` twice stops with "duplicate column name"; that is harmless.

## Testing documents, in merge order
| PR | Piece | Document |
|---|---|---|
| #1 | Multi-tenancy and planner list | `01-c1-p1-planner.md` |
| #2 | Sync in batches | `04-sync-batching.md` |
| #3 | Offline warning | `03-offline-warning.md` |
| #4 | Test log | `06-test-import.md` |
| #5 | Plan page and Overview | `02-p2-foundation.md` |
| #6 | Hook tab | `08-hook.md` |
| #9 | Walkthrough tab | `09-walkthrough.md` |
| #11 | Packaging tab | `07-packaging.md` |
| #8 | Pre-publish tab | `10-prepublish.md` |
| #7 | Field view | `11-field-view.md` |
| #10 | Field sheet (**run its phone test before merging**) | `12-field-sheet.md` |
| #13 | Publish linking | `13-publish-link.md` |
| #14 | Plan importer | `14-importer.md` |
| #12 | Google sign-in (needs your Google credentials) | `05-c2-oauth.md` |
| #15 | CTR Health (has sample data) | `15-ctr-health.md` |
| #17 | Drag-and-drop on the planner list | `16-planner-drag.md` |

Each document's setup switches to that piece's own branch; on `integration/all` you can skip the switch.

## Merging on GitHub
1. #1 into `main`. Use merge commits, not squash, so the stacked PRs stay clean.
2. #2, #3, #4, #5 and #12 sit on #1. #6 to #11, #13, #14 and #17 sit on #5. #15 sits on #12.
3. When a base branch is deleted after merging, GitHub re-points the PRs above it at `main`.
4. Several of these PRs conflict with each other in `src/index.ts`, `src/youtube.ts`, the nav bar, `wrangler.toml` and
   `src/tenancy.test.ts`. The last PR, #16, holds the resolved versions. The simplest path: merge #1 (deleting its
   branch), check that #16 now targets `main`, merge #16, then close any of #2 to #15 and #17 still showing as open. To leave
   a piece out (for example the field sheet), say so first so the combined branch can be rebuilt without it.

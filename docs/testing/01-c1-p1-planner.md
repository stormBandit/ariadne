# Testing: C1 multi-tenancy and P1 Vlog Planner (list page)

This PR is the base of the stack: merge it first.

## Setup
```bash
cd /Users/daltongraff/Desktop/Projects/ariadne
```
```bash
git fetch origin
```
```bash
git switch --detach origin/phase/c1-p1-planner
```
```bash
npm run dev
```
Your main folder's local database has already had both upgrade scripts run. A different database needs
`scripts/c1-tenancy.sql` once, then `scripts/p1-planner.sql` (safe to re-run), each with
`npx wrangler d1 execute ariadne --local --file=<script>`.

## Existing pages still work (C1)
- [ ] Open http://localhost:8787. Your videos are listed as before, and search and the Videos/Shorts chips work.
- [ ] Open a video. Links, messages, keywords, tests and Change History show the data you had before.
- [ ] Add a keyword to a video, then remove it.

## Planner list (P1)
- [ ] Click **Planner** in the nav. You see the list page with search, status chips and a **Create Plan** button.
- [ ] Click **Create Plan**, type a title and press **Create plan**. It appears in Pipeline as Planning.
- [ ] Create another with **Save as idea**. It appears as Idea.
- [ ] Try saving with an empty title. It is refused.
- [ ] Use the up/down buttons. The order changes and survives a page refresh.
- [ ] Change a row's status to Filming. It shows in the "now" strip.
- [ ] **Edit** a plan: change title, location, one-line idea and target date. All four are kept.
- [ ] **Duplicate** a plan. A "(copy)" appears right after it.
- [ ] **Delete** a plan. You are asked to confirm first.
- [ ] Set a plan to Archived. It leaves the Active list and appears under the Archived chip.
- [ ] Search by part of a title, then by location.
- [ ] Narrow the window to phone width. Nothing scrolls sideways.

## Not verified
A real iPhone or Android; two people reordering at once.

## Please check
The default template. From your spec: the three hook beats, eight pre-publish items, thumbnail-frame and
payoff-reaction shots. Invented: the section names (Setup, First stop, Second stop, Payoff, Outro), the two
storyline talking points, the establishing shot and where the outro points sit. All section durations are 0.

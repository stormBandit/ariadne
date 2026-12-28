# Testing: P3 Field view (the shooting checklist)

Stacked on the P2 foundation PR (`feat/p2-foundation`): merge that one first.

## Setup
This PR changes no database tables, so there is nothing to back up. The planner tables from the earlier P1 and P2
testing documents must already be in your local database.
```bash
cd /Users/daltongraff/Desktop/Projects/ariadne
```
```bash
git fetch origin
```
```bash
git switch --detach origin/feat/p3-field-view
```
```bash
npm run dev
```
Open http://localhost:8787/plans, create a made-up plan, open it and click **Field view**. You can also go
straight to `http://localhost:8787/plan?id=<the id in the address bar>&view=field`.

A new plan comes with the default template, so there is already something to tick. The Hook and Walkthrough tabs that edit these
items arrive in their own PRs; the template items are enough to test with.

## The checklist
- [ ] The hook beats come first, then each section with its talking points, vlog shots and B-roll.
- [ ] "Thumbnail frame" and "Payoff reaction" are marked **Must get**, with an orange edge.
- [ ] A section with nothing in it (First stop) says so.
- [ ] Click the text of an item, not the box. It ticks, greys out and is struck through.
- [ ] The bar at the bottom says **Unsaved changes** briefly, then **Saved**, and the "done" count goes up.
- [ ] Tick several quickly, then refresh. All are still ticked.
- [ ] Untick one and refresh. It stays unticked.
- [ ] Scroll to the end. The bar stays at the bottom and does not cover the last item.
- [ ] **Full editor** goes to the plan's tabs. **Field view** comes back with the same ticks.

## When saving fails
- [ ] Stop `npm run dev` (Ctrl+C) and tick a box. The bar turns red, says **Not saved** and **Retrying**, and shows
      **Retry now**.
- [ ] Try to close the browser tab. It warns you. Stay on the page.
- [ ] Start `npm run dev` again and click **Retry now** (or wait up to 30 seconds). It says **Saved**. Refresh: the
      tick is still there.

## Changed on the laptop while the phone is open
- [ ] Open the field view in two tabs. Tick one box in the first and a different box in the second. Refresh both:
      both boxes are ticked.

## Phone width
- [ ] In the browser's device toolbar choose a phone. Nothing scrolls sideways, rows are easy to hit, and the bar
      stays at the bottom.

## On your phone, over the same Wi-Fi
**Read this first.** The app has no sign-in yet. While it is running this way, **anyone on the same network can open
it, and read, change or delete your local data**, and press Sync (which uses your YouTube API key). Only do this on
your home network, never on cafe, hotel or airport Wi-Fi, and stop the server when you are done.

By default the dev server only answers the Mac it runs on. To let the phone in, stop `npm run dev` and start it with:
```bash
npm run dev -- --ip 0.0.0.0
```
Find the Mac's address (Wi-Fi):
```bash
ipconfig getifaddr en0
```
On the phone, open `http://<that address>:8787/plans` (http, not https), open a plan and tap **Field view**. If
macOS asks whether to allow incoming connections, allow it. If the page does not load, check that both devices are on
the same network (guest networks often block devices from seeing each other).

- [ ] The list and the field view load on the phone.
- [ ] Tick a few boxes. The bar says **Saved**, and the Mac shows them after a refresh.
- [ ] Turn the phone's Wi-Fi off and tick a box. The bar says **Not saved**. Turn Wi-Fi on and tap **Retry now**.
- [ ] Press Ctrl+C on the Mac when finished.

## No offline guarantee
Ticks that are not yet **Saved** live only in the open page. If the page is closed, refreshed or dropped by the phone
while it says **Not saved**, those ticks are lost. iPhones may not show a warning before that happens. For filming
without signal, use the field sheet export when it arrives.

## Not verified by the agent
- A real phone, Safari or Firefox, and the `--ip 0.0.0.0` steps above (the agent did not open a server to your
  network; the flag was checked in `wrangler dev --help`). Phone width was a 375px emulation.
- Failures were simulated in the browser, not by stopping the server.
- Text written in the Hook and Walkthrough tabs was added through the API, since those tabs are separate PRs.
- The message for a plan with no beats or sections was not checked by eye.
- There are no automated tests for this page's script; the project has no browser test setup.

## Choices made where the spec was silent (please confirm)
- Transition notes are shown as notes, not checkboxes: the plan has no "checked" state for them. The spec lists them
  among the checkboxes, so say if you want that added.
- Ticked items stay in place, greyed, rather than moving or hiding.
- A hook beat shows its script (or its time label until a script is written).
- There is a "done" count in the bottom bar.
- The view does not refresh by itself. Refresh to pick up text edited on the laptop.

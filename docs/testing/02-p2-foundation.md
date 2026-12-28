# Testing: P2 foundation (plan page, Overview tab, plan APIs)

Stacked on the P1 planner PR (`phase/c1-p1-planner`): merge that one first. The other plan tabs and the field
view are placeholders here; they arrive in their own PRs.

## Setup
No database changes, so there is nothing to back up or run.
```bash
cd /Users/daltongraff/Desktop/Projects/ariadne
```
```bash
git fetch origin
```
```bash
git switch --detach origin/feat/p2-foundation
```
```bash
npm run dev
```
Open http://localhost:8787/plans. Use a made-up plan for this.

## Opening a plan
- [ ] Click **Create Plan**, title it "Test harbour day", press **Create plan**.
- [ ] Click an empty part of its row. The plan page opens with **Overview** selected and **Saved** by the status.
- [ ] Go back. Click the title itself. It opens too.
- [ ] Back on the list, the up/down buttons, status menu, **Edit**, **Duplicate** and **Delete** still do their
      own jobs without opening the plan.
- [ ] Set the status to Filming, then click the card in the strip at the top. The plan opens.

## Overview
- [ ] Fill in every field. After you stop typing it says **Unsaved changes**, then **Saved**.
- [ ] Refresh. Everything is still there.
- [ ] Change the working title and status. The heading and badge follow. **Back to planner** shows both.
- [ ] Target length: type `12`. Refresh: it still says 12.
- [ ] Clear the working title. It says the title was not saved. Refresh: the old title is back.
- [ ] Clear the location and target date. Refresh: both stay empty.

## Tabs and field view
- [ ] Click **Packaging**, **Hook**, **Walkthrough**, **Pre-publish**, **Publish**. Each says "Not built yet".
- [ ] On **Hook**, refresh. You are still on Hook.
- [ ] Click **Field view**. It says "Not built yet" with no tabs. **Full editor** goes back.

## Errors
- [ ] Open http://localhost:8787/plan?id=nope. It says the plan was not found.
- [ ] Stop `npm run dev` (Ctrl+C), then type in the one-line idea. It says **Not saved** and **Retrying**.
      Start `npm run dev` again. Within half a minute it says **Saved**, and a refresh shows your text.
- [ ] Stop the server again, type something, and try to close the tab. The browser warns you. Restart it.

## Changed in two places
Overview fields are saved one at a time, so two tabs never conflict over them: the last edit of a field wins.
The conflict notice is for the plan body (hook, sections, checklists), which has no screen yet. To see it now:

- [ ] Open the same plan in two browser tabs. In each, press Cmd+Option+J to open the console.
- [ ] In tab 1 run `Planner.edit(d => d.description_draft = 'from tab one')`. It says **Saved**.
- [ ] In tab 2 run `Planner.edit(d => d.description_draft = 'from tab two')`. A notice says the plan was
      changed elsewhere.
- [ ] Click **Load the other version**. Running `Planner.plan.doc.description_draft` shows "from tab one".
- [ ] Repeat, and click **Keep my version**. The text from the tab you clicked in is what a refresh shows.

## Phone width
- [ ] Narrow the window to phone width (or use the browser's device toolbar). The tabs wrap, the fields stack in
      one column and nothing scrolls sideways.

## Not verified by the agent
- A real iPhone or Android, and Safari or Firefox. Phone width was checked as a 375px emulation.
- Keyword, title and thumbnail routes have automated tests only; their screen is a later PR.

## Choices made where the spec was silent (please confirm)
- Target length is typed in minutes and stored in seconds.
- One keyword per plan can be the anchor; choosing another moves it.
- A thumbnail concept image must be JPEG, PNG or WebP, at most 50 KB once base64 encoded.
- A plan body is limited to 200 KB.
- Ticking a box counts as a change to the plan body, so an older open copy has to choose a version.
- Hook beats can be ticked, like talking points and shots, because the field sheet needs it.

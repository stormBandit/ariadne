# Testing: Hook tab (plan page)

The cold open as a list of timed beats, each with a label, a script line and a shot note. Stacked on the P2
foundation (PR #5): merge that one first.

## Setup
No database changes, so there is nothing to back up or run. (If the planner does not load at all, do the setup
in `docs/testing/01-c1-p1-planner.md` first.)
```bash
cd /Users/daltongraff/Desktop/Projects/ariadne
```
```bash
git fetch origin
```
```bash
git switch --detach origin/feat/p2-hook
```
```bash
npm run dev
```
Open http://localhost:8787/plans, create a made-up plan called "Test harbour day", click its title, then click
**Hook**.

## The default beats
- [ ] There are three beats: "0-7s confirm the click", "7-25s establish and make it personal" and
      "25-30s open loop". Each has **Timing and purpose**, **Script line** and **Shot note**.
- [ ] Beat 1's up arrow and beat 3's down arrow are greyed out.

## Writing and editing
- [ ] Type a script line and a shot note in beat 1. It says **Unsaved changes**, then **Saved**.
- [ ] Change beat 1's timing label to "0-5s hello".
- [ ] Press Enter inside a script line. It starts a new line.
- [ ] Refresh. You are still on Hook and everything you typed is there.

## Add, reorder, remove
- [ ] Click **Add beat**. An empty Beat 4 appears with the cursor in its label. Type "30-40s extra".
- [ ] Click its up arrow twice. It is now Beat 2, the others have moved down, and the numbers are in order.
      Its text moved with it.
- [ ] Click a down arrow, wait for **Saved** and refresh. The order is kept.
- [ ] Click **Remove** on a beat that has text. A popup names the beat. Click **Cancel**: nothing changes.
- [ ] Click **Remove** again, then **Delete**. The beat is gone. Refresh: still gone.
- [ ] Click **Add beat**, then **Remove** on that empty beat. It goes without a popup.
- [ ] Remove every beat. It says "No hook beats yet." and **Add beat** still works.

## Keyboard
- [ ] Tab to an up or down arrow and press Enter repeatedly. The same beat keeps moving.
- [ ] Press Enter on **Remove** for a beat with text. The popup opens with **Cancel** selected.

## Other plans
- [ ] Go back and create a second plan. Its Hook tab shows the three default beats, not your edits.
- [ ] Duplicate the first plan from the list. The copy has your beats. Editing the copy leaves the first alone.

## Errors
- [ ] Stop `npm run dev` (Ctrl+C) and type in a script line. It says **Not saved** and **Retrying**. Start it
      again. Within half a minute it says **Saved**, and a refresh shows your text.
- [ ] Open the plan in two browser tabs, both on Hook. Type in the first and wait for **Saved**, then type in the
      second. The second says the plan was changed elsewhere. **Load the other version** shows the first tab's
      text in the beats.

## Phone width
- [ ] Narrow the window to phone width. Beats stack in one column, the arrows and Remove are big enough to tap,
      and nothing scrolls sideways.

## Not verified by the agent
- A real iPhone or Android, and Safari or Firefox. Phone width was checked as a 375px emulation.
- Typing and clicks were mostly simulated by script; the keyboard steps, the duplicate step and the two error
  cases above were not run.
- There are no automated tests for this tab: it is browser code only, and the repo tests only the Worker.

## Choices made where the spec was silent (please confirm)
- The time range is part of the label text (as in the default template), not separate start and end fields.
- Reordering uses up and down buttons, as on the planner list, not dragging.
- Removing asks first only if the beat has any text. The popup's button says **Delete**.
- There are no tick boxes here; beats are ticked in the field view.
- There is no "reset to the default beats" button.

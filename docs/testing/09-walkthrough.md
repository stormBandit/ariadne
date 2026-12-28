# Testing: Walkthrough tab (handoff 6.4)

Stacked on the plan page PR (`feat/p2-foundation`): merge that one first.

## Setup
No database changes beyond what the planner already has, so there is nothing to back up or run.
```bash
cd /Users/daltongraff/Desktop/Projects/ariadne
```
```bash
git fetch origin
```
```bash
git switch --detach origin/feat/p2-walkthrough
```
```bash
npm run dev
```
Open http://localhost:8787/plans and use a made-up plan.

## A new plan
- [ ] Create a plan called "Test harbour day", open it, and on **Overview** set target length to `10`.
- [ ] Click **Walkthrough**. You see five sections (Setup, First stop, Second stop, Payoff, Outro).
- [ ] The bar at the top says **0:00 planned of 10:00, 10:00 left** and **5 sections have no time yet**.
- [ ] Under it, **Thumbnail frame** and **Payoff reaction** each name a shot.

## Times and the pace budget
- [ ] In Setup's **Time** box type `2:30`. The bar says 2:30 planned, 7:30 left.
- [ ] In First stop type `5`, then click elsewhere. The box changes to `5:00`.
- [ ] In Second stop type `4.5`. The bar turns red: **Over budget by 2:00: 12:00 planned, target 10:00**.
- [ ] Scroll to the bottom. The red bar stays at the top of the screen.
- [ ] Type `2:99` in Payoff. It says the time was not saved, and the total does not change. Clear the box.
- [ ] On **Overview** set target length to `15`, go back to **Walkthrough**. The warning is gone.
- [ ] Clear the target length. The bar asks you to set one. Set it back to `10`.

## Sections
- [ ] Press the down arrow on section 1. It becomes section 2. Press up and it returns.
- [ ] The up arrow on the first section and the down arrow on the last are greyed out.
- [ ] Click **+ Section** at the bottom. A new empty section appears with the cursor in its name. Type "Extra".
- [ ] Press **✕** beside its arrows. It asks first. **Cancel** keeps it; do it again and **Delete** removes it.

## Talking points, shots and transition note
- [ ] In First stop click **+ Talking point** and type a long sentence. The box grows to fit.
- [ ] Click **+ Vlog shot** and **+ B-roll shot** and describe each.
- [ ] Tick a talking point and a shot. The text is struck through.
- [ ] Type something in the **Transition note**.
- [ ] Press **✕** on a filled item: it asks first. Press **✕** on a new empty one: it just goes.
- [ ] Wait for **Saved**, then refresh. Order, times, items, ticks and the note are all still there.

## Must get and tags
- [ ] Tick **Must get** on a shot. Its box gets an orange outline.
- [ ] On your B-roll shot choose **Thumbnail frame**. Setup's old thumbnail shot changes to **No tag**, and the
      line at the top now names your B-roll shot.
- [ ] Delete the payoff reaction shot. The top line says **Payoff reaction: no shot tagged yet** in orange.
- [ ] Refresh. The tags are as you left them.

## Phone width
- [ ] Narrow the window to phone width. The name, time and arrows wrap onto two lines, nothing scrolls sideways,
      and the pace bar stays at the top while you scroll.
- [ ] Add, tick, reorder and delete something at this width.

## Errors
- [ ] Stop `npm run dev`, type in a talking point. It says **Not saved** and **Retrying**. Start it again; within
      half a minute it says **Saved**, and a refresh shows your text.

## Not verified by the agent
- A real iPhone or Android, Safari or Firefox, and the on-screen keyboard. Phone width was a 375px emulation.
- The browser checks were driven by script, not by hand. The server-down and refresh-after-ticking steps above
  were not run for this tab.

## Choices made where the spec was silent (please confirm)
- Section time is typed as `m:ss` or as minutes (`2.5`).
- A section with no time counts as zero, and the bar says how many have none.
- Only one shot in a plan can be the thumbnail frame, and one the payoff reaction. Choosing a tag moves it.
- Sections can be reordered; items inside a section cannot.
- Deleting a section always asks; deleting a talking point or shot asks only if it has text.
- There is one checkbox per shot (no separate "checked in edit" state).

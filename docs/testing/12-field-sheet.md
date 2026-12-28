# Testing: P3 field sheet export and import

Stacked on the P2 foundation PR (`feat/p2-foundation`): merge that one first.

## Setup
No database changes, so there is nothing to back up or run.
```bash
cd /Users/daltongraff/Desktop/Projects/ariadne
```
```bash
git fetch origin
```
```bash
git switch --detach origin/feat/p3-field-sheet
```
```bash
npm run dev
```
Open http://localhost:8787/plans and make a plan with a made-up title. A new plan already has hook beats,
sections and shots. Open it, open **Field sheet (no signal needed)** under the title, and click
**Download field sheet**.

## 1. Real-phone spike (do this first)

`PLAN.md` asks for this before the feature is built. The agent could not do it, so several ways of getting ticks
off the phone were built. This section decides which ones stay.

Do it once on an iPhone and once on an Android phone. Get the downloaded `.html` file onto the phone the way you
really would (AirDrop, Drive, email to yourself), then turn on **Airplane mode**.

| Check | iPhone | Android |
|---|---|---|
| a. Which app opened the file (Files preview, Safari, Chrome, ...)? | | |
| b. Is the red "Scripts are not running" box gone? Are the buttons at the bottom there? | | |
| c. Tick 3 boxes, fully close the app, reopen the file. Still ticked? | | |
| d. **Share my progress** shown? Can you save it to Files / send it to yourself? | | |
| e. **Download my progress**: can you find the file afterwards? | | |
| f. **Copy progress code**, paste into Notes. Is the whole text there? | | |
| g. **Print** (or the share sheet's Print) to PDF. Readable, boxes and ticks visible? | | |

Then turn Airplane mode off and import what you got (section 3).

What the results would mean:

- **b fails on a phone** (likely in the iPhone Files preview, which does not run scripts): nothing on the page can
  save or export. If Safari or Chrome can open the same file easily, keep the design and add instructions to the
  sheet. If they cannot, the file approach needs changing: paper only, or serving the sheet as a page the phone
  saves while online (a new, offline-capable design).
- **c fails:** expected to be possible. The design holds as long as d, e or f works, but you must export before
  closing the app. If that is too risky in the field, the design needs to change.
- **d, e and f all fail:** there is no way off the phone. Change the design (paper plus ticking by hand in the
  Field view, or the offline-capable page above).
- **Only one of d, e, f works on both phones:** keep it and remove the other buttons.
- **Ticking the boxes is fiddly or text is too small:** tell me; that is a styling change only.

## 2. Export
- [ ] The downloaded file is named `field-sheet-<your-title>.html`.
- [ ] Double-click it on the Mac. It shows the title, the hook beats and each section with **Say**, **Vlog shots**,
      **B-roll** and the transition note.
- [ ] It does **not** show titles, keywords, thumbnails, description, tags or the pre-publish checklist.
- [ ] With Wi-Fi off, reload it. It looks the same.
- [ ] Tick two boxes. The count at the top goes up. Reload: note whether they stayed.
- [ ] Make a plan titled `<b>Tea</b> & "cake"`. Its sheet shows exactly those characters, not bold text.
- [ ] Press Cmd+P on the sheet. The preview has no buttons and no red box.
- [ ] Narrow the window to phone width. Nothing scrolls sideways.

## 3. Import
- [ ] On the sheet, tick a few boxes and click **Download my progress**. On the plan page, choose that file under
      **Progress file**. It says how many items were ticked and **Saved**.
- [ ] Choose the same file again. Same message, nothing else changes.
- [ ] On the sheet, click **Copy progress code**, paste it into the plan page's box, click **Import pasted code**.
- [ ] Download a new sheet from the plan. The imported boxes are already ticked.
- [ ] To see the ticks now (the tabs that show them are other PRs): on the plan page press Cmd+Option+J and run
      `Planner.plan.doc.sections[0].talking_points.map(t => [t.text, t.checked])`.

## 4. Error cases
- [ ] Click **Import pasted code** with the box empty. It asks you to paste first.
- [ ] Paste `hello` and import. It says that is not a progress file or code.
- [ ] Import one plan's progress file into a different plan. It says it is for a different plan.
- [ ] A removed item: before importing, run in the console
      `Planner.edit(d => d.sections[0].talking_points.splice(0, 1))`, then import a file that had it ticked. It
      says 1 item is no longer in the plan, ignored.
- [ ] Stop `npm run dev` and click **Download field sheet**. It says it did not work. Start it again.
- [ ] At phone width, open the Field sheet panel on the plan page. Everything fits.

## Not verified by the agent
- **Any real phone.** Nothing in section 1 has been tried.
- The sheet opened from a file (`file://`). It was checked served by the local dev server, at 375px emulation.
- A real file landing in Downloads, the share button, a successful clipboard copy (the automated browser refuses
  clipboard access, so only the manual-copy message was seen) and the print layout.
- Safari and Firefox.

## Choices made where the spec was silent (please confirm)
- Boxes already ticked in the plan are ticked on the sheet. Unticking on the sheet does nothing on import.
- The transition note, say-lines and shot notes are shown as text, not checkboxes.
- A newly imported tick is timed at the moment of import, not when you ticked it on the phone.
- In the progress file, `exported_at` is when the progress was saved on the phone, and `export_version` is 1.
- The panel is in the plan page header, in both the full editor and the Field view.

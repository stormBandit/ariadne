# Testing: P2 Packaging tab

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
git switch --detach origin/feat/p2-packaging
```
```bash
npm run dev
```
Open http://localhost:8787/plans, create a made-up plan ("Test harbour day"), open it and click **Packaging**.

## Keyword research
- [ ] Type a keyword in **New keyword** and press **Add** (or Enter). A row appears. Add a second one.
- [ ] Fill in score, search volume, competition and notes. The header goes to **Saved**. Refresh: all still there.
- [ ] Type `500` as a score. It says **Not saved: check the score.** Refresh: the last valid score is back.
- [ ] Tick **Anchor keyword** on one row, then on the other. Only one is ever ticked, also after a refresh.
- [ ] Press **Delete** on a row, then **Cancel**: it stays. **Delete** again and confirm: it goes.

## Title variants
- [ ] Add three titles. Each shows its length out of 100.
- [ ] Paste something longer than 100 characters into one. It turns red and says it is too long for YouTube.
- [ ] Tick **Test candidate** on two. Tick a third: a note asks you to pick one or two.
- [ ] Clear a title completely. It says it is not saved. Refresh: the old title is back.

## Thumbnail concepts
- [ ] Press **Add concept** twice.
- [ ] On the first, press **Upload image** and pick a large photo (not a private one). It appears after a moment.
      Refresh: it is still there, and looks good enough to judge a thumbnail by.
- [ ] Press **Replace image** and pick another. **Remove image** asks first, then shows **No image**.
- [ ] Try uploading a file that is not an image (rename a text file to `x.png`). It says **Image not saved**.
- [ ] Type overlay text. Tick **Faces**, **Text or arrow**, **Clear subject**: the count reaches **3/3 elements**.
- [ ] Tick **Test candidate** on one concept, then on the other. Only one is ever ticked.
- [ ] **Delete concept** asks first.

## Description and tags
- [ ] Type a description over two or three lines. Refresh: it is kept. **Copy**, then paste somewhere: it matches.
- [ ] Type `road trip, ferry, harbour` in Tags. It says 3 tags, 25/500 characters. Refresh: kept.

## Chapters
The Walkthrough screen is a separate PR, so set section lengths from the console for now.

- [ ] Press Cmd+Option+J and run
      `Planner.edit(d => d.sections.forEach((s, i) => s.target_sec = [45, 60, 90, 120, 30][i]))`
- [ ] Click **Overview**, then **Packaging**. Chapters read 00:00, 00:45, 01:45, 03:15, 05:15 with the section names.
- [ ] Change a line by hand. It says **Edited by you**. Refresh: your text is kept.
- [ ] Press **Reset to walkthrough** and confirm. The generated list returns.
- [ ] Delete lines until only two are left. A note says YouTube needs at least 3 chapters. Reset again.
- [ ] Set one length to 5 the same way as above. A note says chapters must be 10 seconds apart.

## Errors
- [ ] Stop `npm run dev` (Ctrl+C) and change a title. Under it: **Not saved ... Retrying**. Try to close the
      browser tab: it warns you. Start `npm run dev` again; within a few seconds the message clears.

## Phone width
- [ ] With the browser's device toolbar at 375px wide, everything stacks in one column and nothing scrolls
      sideways. Tickboxes and buttons are easy to hit.

## Not verified by the agent
- A real iPhone or Android (including picking a photo from the camera roll), Safari and Firefox.
- A real camera photo. Uploads were tried with generated images, one of them random noise (about 31 KB saved).
- **Copy** was tried for the description only, in the built-in browser. Its fallback for plain `http` on a phone
  was not tried.
- Pasting chapters into YouTube.

## Choices made where the spec was silent (please confirm)
- Chapters are an editable text box. Until you edit it, it follows the walkthrough. Once edited, your text is
  kept in the plan and no longer follows, until **Reset to walkthrough** (emptying the box also resets it after a
  refresh).
- The first section starts at 00:00, so the hook's seconds are expected to be part of the first section's length.
- A section with no length or no name is still listed (unnamed ones as "Section 2" and so on).
- Chapters are not inserted into the description; you copy each separately.
- Only one thumbnail concept can be the test candidate. Titles can have any number, with a note above two.
- Images are shrunk to at most 640x360, smaller if needed to fit, and saved as JPEG. Transparent areas of a PNG
  turn black.
- Titles over 100 characters, descriptions over 5,000 and tags over 500 are flagged, not blocked.
- There is no reordering of titles, keywords or concepts, and no "winner" mark (that belongs after publishing).

# Testing: Pre-publish tab (checklist and disclosure flag)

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
git switch --detach origin/feat/p2-prepublish
```
```bash
npm run dev
```
Open http://localhost:8787/plans, click **Create Plan**, title it "Sample lighthouse day", create it, open it and
click **Pre-publish**. Use a made-up plan.

## Checklist
- [ ] You see the default items and **0 of 7 done**. The disclosure item is greyed, says it is not needed and is
      not counted.
- [ ] Tick two items. They are struck through, the count says **2 of 7 done** and the bar fills. It says
      **Saved**.
- [ ] Refresh. Both ticks are still there.
- [ ] Click into an item's text and reword it. It says **Saved**; a refresh keeps the new wording.
- [ ] Type "Sample extra step" in the box at the bottom and press Enter. It appears last and the count is out
      of 8. The box is empty and ready for the next one.
- [ ] Press **Add** with the box empty, or with only spaces. Nothing is added.
- [ ] Use the up and down arrows on your item. It moves; a refresh keeps the order. The first item's up arrow
      and the last item's down arrow are greyed.
- [ ] Press the cross on your item. It asks first. **Cancel** keeps it; **Delete** removes it.
- [ ] Tick every counted item. The bar turns green.

## Comped or sponsored
- [ ] Tick the disclosure item while the box at the top is off, then turn **Comped or sponsored** on. The
      disclosure item is unticked, counted again, and shows the three requirements in orange. There is still
      only one disclosure item, with your other items unchanged.
- [ ] Its cross is greyed out while the box is on.
- [ ] Go **Back to planner**. The row says **Disclosure**. Open the plan again: the box is still on.
- [ ] Turn the box off. The item stays, greyed and not counted.
- [ ] Reword the disclosure item, then turn the box on. Your wording is kept and no second item appears.
- [ ] Turn the box off, delete the disclosure item, then turn the box on. A new disclosure item is added at the
      end of the list.
- [ ] Make a second plan with the disclosure option set in the **Create Plan** popup (if it offers one), or turn
      it on straight away. Its Pre-publish tab has exactly one disclosure item.

## Errors
- [ ] Stop `npm run dev` (Ctrl+C) and tick an item. It says **Not saved** and **Retrying**. Start the server
      again; within half a minute it says **Saved**, and a refresh shows the tick.

## Phone width
- [ ] At phone width the arrows and cross sit under each item, long items wrap onto more lines and nothing
      scrolls sideways.

## Not verified by the agent
- A real iPhone or Android, and Safari or Firefox. Phone width was checked as a 375px emulation in the
  built-in browser.
- The server-stopped case, and the plan list's **Disclosure** label after using this tab.
- Most clicks in the browser check were driven by script, not by hand.

## Choices made where the spec was silent (please confirm)
- While a plan is not comped or sponsored, its disclosure item is shown greyed and left out of the progress
  count.
- Turning the box on clears an earlier tick on the disclosure item, so it is checked afresh.
- While the box is on, the disclosure item can be reworded and moved but not deleted. If it is missing, opening
  the tab adds it back.
- Turning the box off never removes or changes an item.
- The template's disclosure item is recognised by its exact wording until you edit it on this tab or the tab
  adds one itself. A disclosure item you wrote yourself from scratch is not recognised, so turning the box on
  adds the standard one alongside it.
- Deleting an item with text asks first.

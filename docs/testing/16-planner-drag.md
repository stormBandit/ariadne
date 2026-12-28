# Testing: drag-and-drop on the planner list

No database change. Uses SortableJS 1.15.7 (MIT), copied into `public/vendor/`.

Run `npm run dev`, open `/plans`, and have at least three plans that are not live or archived.

## Desktop

- [ ] Each pipeline plan has a `⠿` handle. Published plans have none.
- [ ] Drag a plan by its handle to the top, to the bottom and to the middle. Reload after each: the order holds.
- [ ] Clicking the handle does not open the plan. Clicking elsewhere on the row still does.
- [ ] The up and down arrows still work.
- [ ] Pick a status filter and drag within the filtered list. Back on Active, the dragged plan sits next to the
      plan you dropped it beside.
- [ ] On the Archived filter there are no handles.
- [ ] Stop `npm run dev`, then drag a plan: an error shows and the list returns to its old order.

## Phone

Needs a real phone on the same network (`npx wrangler dev --ip 0.0.0.0`, then open your computer's address).

- [ ] Press and hold the handle briefly, then drag. The plan moves.
- [ ] Swiping elsewhere on a row scrolls the page.
- [ ] Dragging near the top or bottom edge scrolls a long list.

## Not covered

Walkthrough sections and hook beats in the plan editor still use arrow buttons only.

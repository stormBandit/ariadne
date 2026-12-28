// Pre-publish tab: the checklist and the disclosure flag. See the contract at
// the top of plan.js.
(() => {
  // The default template's disclosure item (schema.sql). It is recognised by
  // this text until it carries kind: 'disclosure', which survives rewording.
  const TEMPLATE_TEXT =
    'Disclosure done (spoken, description and paid-promotion toggle) if comped or sponsored';
  const ITEM_TEXT = 'Disclosure done: said on camera, in the description, and paid-promotion toggle on';

  const findDisclosure = (items) =>
    items.find((i) => i.kind === 'disclosure') ?? items.find((i) => i.text === TEMPLATE_TEXT);

  // A plan that isn't comped or sponsored doesn't need its disclosure item, so
  // that item is left out of the count.
  function progress(items, flagged) {
    const skip = flagged ? undefined : findDisclosure(items);
    const counted = items.filter((i) => i !== skip);
    return { done: counted.filter((i) => i.checked).length, total: counted.length };
  }

  // For src/prepublish.test.ts.
  globalThis.PrepublishLogic = { TEMPLATE_TEXT, findDisclosure, progress };

  function element(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function button(text, label, onClick, disabled) {
    const el = element('button', 'small secondary', text);
    el.type = 'button';
    el.setAttribute('aria-label', label);
    el.title = label;
    el.disabled = Boolean(disabled);
    el.addEventListener('click', onClick);
    return el;
  }

  const flagged = () => Boolean(Planner.plan.disclosure_flag);
  const items = () => Planner.plan.doc.prepublish;

  function addItem(text, extra) {
    const item = { id: Planner.newId('pp'), text, checked: false, checked_at: null, ...extra };
    Planner.edit((doc) => doc.prepublish.push(item));
    return item;
  }

  // Changes one item, found by id in whatever document is current.
  function change(id, mutate) {
    Planner.edit((doc) => {
      const index = doc.prepublish.findIndex((i) => i.id === id);
      if (index >= 0) mutate(doc.prepublish, index);
    });
  }

  function setDisclosure(on) {
    Planner.saveFields({ disclosure_flag: on ? 1 : 0 });
    // A tick made before the plan needed disclosure doesn't count for it.
    const item = findDisclosure(items());
    if (on && item?.checked) Planner.setChecked(item.id, false);
  }

  function draw(panel, focus) {
    // A flagged plan always has its disclosure item. Nothing is ever removed
    // or reworded here.
    if (flagged() && !findDisclosure(items())) addItem(ITEM_TEXT, { kind: 'disclosure' });
    const disclosure = findDisclosure(items());

    const flag = element('label', 'pp-flag');
    const toggle = element('input');
    toggle.type = 'checkbox';
    toggle.id = 'pp-disclosure';
    toggle.checked = flagged();
    toggle.addEventListener('change', () => {
      setDisclosure(toggle.checked);
      draw(panel, '#pp-disclosure');
    });
    const flagText = element('span');
    flagText.append(
      element('strong', '', 'Comped or sponsored'),
      element('span', 'pp-note', 'Turn on if any stop was free, discounted or paid for. Disclosure then needs ' +
        'all three: said on camera, written in the description, and the paid-promotion toggle.')
    );
    flag.append(toggle, flagText);

    const count = element('div', 'pp-count');
    count.setAttribute('role', 'status');
    const bar = element('div', 'pp-bar');
    bar.setAttribute('aria-hidden', 'true');
    const fill = element('div');
    bar.append(fill);
    function showProgress() {
      const { done, total } = progress(items(), flagged());
      count.textContent = total ? `${done} of ${total} done` : 'No items yet';
      fill.style.width = total ? `${(done / total) * 100}%` : '0';
      bar.classList.toggle('complete', total > 0 && done === total);
    }
    showProgress();

    const list = element('ul', 'pp-list');
    items().forEach((item, index) => {
      const isDisclosure = item === disclosure;
      const row = element('li', 'pp-item');
      row.dataset.id = item.id;
      if (isDisclosure) row.classList.add(flagged() ? 'pp-required' : 'pp-skipped');

      const tick = element('input', 'pp-tick');
      tick.type = 'checkbox';
      tick.checked = Boolean(item.checked);
      tick.setAttribute('aria-label', `Done: ${item.text}`);
      row.classList.toggle('pp-done', tick.checked);
      tick.addEventListener('change', () => {
        Planner.setChecked(item.id, tick.checked);
        row.classList.toggle('pp-done', tick.checked);
        showProgress();
      });

      // The wrapper's hidden copy of the text sizes the textarea (see the css).
      const grow = element('div', 'pp-grow');
      const text = element('textarea', 'pp-text');
      text.rows = 1;
      text.value = item.text ?? '';
      text.setAttribute('aria-label', `Item ${index + 1}`);
      grow.dataset.value = text.value;
      text.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') e.preventDefault();
      });
      text.addEventListener('input', () => {
        grow.dataset.value = text.value;
        tick.setAttribute('aria-label', `Done: ${text.value}`);
        change(item.id, (all, i) => {
          if (isDisclosure) all[i].kind = 'disclosure';
          all[i].text = text.value;
        });
      });
      grow.append(text);

      const body = element('div', 'pp-body');
      body.append(grow);
      if (isDisclosure) {
        body.append(element('div', 'pp-note', flagged()
          ? 'Required: said on camera, in the description, and the paid-promotion toggle.'
          : 'Not needed unless this plan is comped or sponsored. Not counted.'));
      }

      const move = (by) => {
        change(item.id, (all, i) => {
          const [moved] = all.splice(i, 1);
          all.splice(i + by, 0, moved);
        });
        draw(panel, `[data-id="${CSS.escape(item.id)}"] .pp-text`);
      };
      const locked = isDisclosure && flagged();
      const actions = element('div', 'pp-actions');
      actions.append(
        button('↑', 'Move up', () => move(-1), index === 0),
        button('↓', 'Move down', () => move(1), index === items().length - 1),
        button('✕', locked ? 'Turn off "Comped or sponsored" to delete this' : 'Delete item', async () => {
          const current = items().find((i) => i.id === item.id);
          if (current?.text && !(await confirmModal(`Delete "${current.text}"?`))) return;
          change(item.id, (all, i) => all.splice(i, 1));
          draw(panel, '#pp-new');
        }, locked)
      );

      row.append(tick, body, actions);
      list.append(row);
    });

    const form = element('form', 'pp-add');
    const input = element('input');
    input.id = 'pp-new';
    input.placeholder = 'Add a checklist item';
    input.setAttribute('aria-label', 'New checklist item');
    const add = element('button', '', 'Add');
    add.type = 'submit';
    form.append(input, add);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!input.value.trim()) return input.focus();
      addItem(input.value.trim());
      draw(panel, '#pp-new');
    });

    panel.replaceChildren(flag, count, bar, list, form);
    if (focus) panel.querySelector(focus)?.focus();
  }

  Planner.registerTab('prepublish', (panel) => draw(panel));
})();

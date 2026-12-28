// Hook tab: the cold open as an ordered list of timed beats. See the contract
// at the top of plan.js. Beats are looked up by id on every change, because a
// reload replaces the document.
(() => {
  const FIELDS = [
    { key: 'label', name: 'Timing and purpose', tag: 'input', placeholder: 'e.g. 0-7s confirm the click' },
    { key: 'script', name: 'Script line', tag: 'textarea', placeholder: 'What you say' },
    { key: 'shot_note', name: 'Shot note', tag: 'textarea', placeholder: 'What the camera sees' },
  ];

  function element(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function button(action, text, label, onClick) {
    const el = element('button', 'small secondary', text);
    el.type = 'button';
    el.dataset.action = action;
    el.setAttribute('aria-label', label);
    el.addEventListener('click', onClick);
    return el;
  }

  function change(id, key, value) {
    Planner.edit((doc) => {
      const beat = doc.hook_beats.find((b) => b.id === id);
      if (beat) beat[key] = value;
    });
  }

  function add(panel) {
    const id = Planner.newId('hb');
    Planner.edit((doc) => {
      doc.hook_beats.push({ id, label: '', script: '', shot_note: '', checked: false, checked_at: null });
    });
    render(panel);
    panel.querySelector(`[data-beat="${id}"] input`).focus();
  }

  function move(panel, id, step) {
    Planner.edit((doc) => {
      const beats = doc.hook_beats;
      const from = beats.findIndex((b) => b.id === id);
      const to = from + step;
      if (from < 0 || to < 0 || to >= beats.length) return;
      beats.splice(to, 0, ...beats.splice(from, 1));
    });
    render(panel);
    // Keep focus on the beat that moved, so it can be moved again. At either
    // end that button is disabled, so use the other one.
    const card = panel.querySelector(`[data-beat="${id}"]`);
    const [same, other] = step < 0 ? ['up', 'down'] : ['down', 'up'];
    const next = card?.querySelector(`[data-action="${same}"]:enabled`) ??
      card?.querySelector(`[data-action="${other}"]`);
    next?.focus();
  }

  // An untouched empty beat goes without asking.
  async function remove(panel, id) {
    const beat = Planner.plan.doc.hook_beats.find((b) => b.id === id);
    if (!beat) return;
    if (FIELDS.some(({ key }) => beat[key]?.trim())) {
      const name = beat.label?.trim() ? `the beat "${beat.label.trim()}"` : 'this beat';
      const answer = confirmModal(`Remove ${name}? Its script and shot note go with it.`);
      // Otherwise Enter would press Remove again, behind the popup.
      qs('confirm-modal-cancel').focus();
      if (!(await answer)) return;
    }
    Planner.edit((doc) => {
      doc.hook_beats = doc.hook_beats.filter((b) => b.id !== id);
    });
    render(panel);
    panel.querySelector('[data-action="add"]').focus();
  }

  function card(panel, beat, index, count) {
    const item = element('li', 'hk-beat');
    item.dataset.beat = beat.id;
    const number = `beat ${index + 1}`;

    const up = button('up', '↑', `Move ${number} up`, () => move(panel, beat.id, -1));
    up.disabled = index === 0;
    const down = button('down', '↓', `Move ${number} down`, () => move(panel, beat.id, 1));
    down.disabled = index === count - 1;
    const actions = element('div', 'hk-actions');
    actions.append(up, down, button('remove', 'Remove', `Remove ${number}`, () => remove(panel, beat.id)));
    const header = element('div', 'hk-header');
    header.append(element('h2', 'hk-number', `Beat ${index + 1}`), actions);
    item.append(header);

    for (const { key, name, tag, placeholder } of FIELDS) {
      const wrap = element('label', 'plan-field');
      const control = element(tag);
      control.name = key;
      control.placeholder = placeholder;
      control.value = beat[key] ?? '';
      control.addEventListener('input', () => change(beat.id, key, control.value));
      wrap.append(name, control);
      item.append(wrap);
    }
    return item;
  }

  function render(panel) {
    const beats = Planner.plan.doc.hook_beats;
    const intro = element('p', 'hk-intro', 'The cold open, beat by beat. Each beat has its line and its shot.');
    const list = element('ol', 'hk-beats');
    list.append(...beats.map((beat, index) => card(panel, beat, index, beats.length)));
    const empty = element('p', 'empty-state', 'No hook beats yet.');
    empty.hidden = beats.length > 0;
    const addButton = button('add', 'Add beat', 'Add beat', () => add(panel));
    panel.replaceChildren(intro, empty, list, addButton);
  }

  Planner.registerTab('hook', render);
})();

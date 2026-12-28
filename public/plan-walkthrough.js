// Walkthrough tab: ordered sections with a pace budget, talking points, vlog
// and B-roll shots and a transition note. See the contract at the top of plan.js.
(() => {
  const ROLES = [
    ['', 'No tag'],
    ['thumbnail_frame', 'Thumbnail frame'],
    ['payoff_reaction', 'Payoff reaction'],
  ];

  // --- Durations and pace (no DOM, tested in src/walkthrough.test.ts) ---

  // "2:30", or minutes such as "2" and "2.5", to seconds. Blank is null (no
  // target); anything else is undefined (hold off saving).
  function parseDuration(value) {
    const text = value.trim();
    if (!text) return null;
    const clock = /^(\d{0,3}):([0-5]\d)$/.exec(text);
    if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
    if (/^(\d{1,3}(\.\d*)?|\.\d+)$/.test(text)) return Math.round(Number(text) * 60);
    return undefined;
  }

  const formatDuration = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

  // Section targets added up against the plan's target length (0 or null is
  // "not set" for both).
  function pace(sections, targetSec) {
    const planned = sections.reduce((sum, s) => sum + (s.target_sec || 0), 0);
    const untimed = sections.filter((s) => !s.target_sec).length;
    const target = targetSec || null;
    const over = target !== null && planned > target;

    let text;
    if (!target) text = `${formatDuration(planned)} planned. Set a target length on the Overview tab to check the pace.`;
    else if (over) {
      text = `Over budget by ${formatDuration(planned - target)}: ${formatDuration(planned)} planned, target ${formatDuration(target)}.`;
    } else {
      text = `${formatDuration(planned)} planned of ${formatDuration(target)}, ${formatDuration(target - planned)} left.`;
    }
    const note = untimed ? `${untimed} ${untimed === 1 ? 'section has' : 'sections have'} no time yet.` : '';
    return { planned, target, over, untimed, text, note };
  }

  // --- Changes. Items are looked up by id, as a reload replaces the document ---

  function editSection(sectionId, mutate) {
    Planner.edit((doc) => {
      const section = doc.sections.find((s) => s.id === sectionId);
      if (section) mutate(section, doc);
    });
  }

  const editItem = (sectionId, list, itemId, mutate) =>
    editSection(sectionId, (section, doc) => {
      const item = section[list].find((i) => i.id === itemId);
      if (item) mutate(item, doc);
    });

  // --- Elements ---

  function el(tag, className, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...children);
    return node;
  }

  // `key` is how focus finds its way back after the tab is rebuilt.
  function keyed(node, key) {
    node.dataset.wtKey = key;
    return node;
  }

  function button(text, key, onClick, { label, className = 'small secondary' } = {}) {
    const node = keyed(el('button', className, text), key);
    node.type = 'button';
    if (label) node.setAttribute('aria-label', label);
    node.addEventListener('click', onClick);
    return node;
  }

  function textBox(tag, value, key, label, onInput) {
    const node = keyed(el(tag, 'wt-text'), key);
    if (tag === 'input') node.type = 'text';
    else node.rows = 1;
    node.value = value ?? '';
    node.placeholder = label;
    node.setAttribute('aria-label', label);
    node.addEventListener('input', () => {
      if (tag === 'textarea') grow(node);
      onInput(node.value);
    });
    return node;
  }

  function grow(node) {
    node.style.height = 'auto';
    node.style.height = `${node.scrollHeight + 2}px`;
  }

  function checkbox(checked, label, onChange) {
    const node = el('input');
    node.type = 'checkbox';
    node.checked = !!checked;
    node.setAttribute('aria-label', label);
    node.addEventListener('change', () => onChange(node.checked));
    return node;
  }

  // --- The tab ---

  function render(panel) {
    const redraw = (focusKey) => {
      const scroll = window.scrollY;
      render(panel);
      window.scrollTo(window.scrollX, scroll);
      if (!focusKey) return;
      const target = panel.querySelector(`[data-wt-key="${focusKey}"]`);
      target?.focus();
      target?.scrollIntoView({ block: 'nearest' });
    };
    const sections = Planner.plan.doc.sections;

    const summary = el('strong');
    const summaryNote = el('span', 'wt-note');
    const fill = el('div', 'wt-fill');
    const bar = el('div', 'wt-bar', fill);
    bar.setAttribute('aria-hidden', 'true');
    const tagged = el('div', 'wt-tagged');
    const budget = el('div', 'wt-budget', summary, summaryNote, bar);
    budget.setAttribute('role', 'status');
    budget.style.top = `${document.querySelector('.app-nav')?.offsetHeight ?? 0}px`;

    function showBudget() {
      const { planned, target, over, text, note } = pace(Planner.plan.doc.sections, Planner.plan.target_length_sec);
      summary.textContent = over ? `⚠ ${text}` : text;
      summaryNote.textContent = note;
      budget.classList.toggle('over', over);
      bar.hidden = !target;
      fill.style.width = target ? `${Math.min(100, (planned / target) * 100)}%` : '0';
    }

    // The two shots packaging depends on.
    function showTagged() {
      const shots = Planner.plan.doc.sections.flatMap((s) => s.shots);
      tagged.replaceChildren(
        ...ROLES.slice(1).map(([role, name]) => {
          const shot = shots.find((s) => s.role === role);
          const line = el('div', shot ? '' : 'wt-missing', `${name}: `);
          line.append(shot ? shot.text || '(shot with no description)' : 'no shot tagged yet');
          return line;
        })
      );
    }

    // `question` returns what to confirm, or null when nothing would be lost.
    function removeButton(key, name, question, remove, focusAfter) {
      return button('✕', key, async () => {
        const ask = question();
        if (ask && !(await confirmModal(ask))) return;
        remove();
        redraw(focusAfter);
      }, { label: `Remove ${name}`, className: 'small secondary wt-remove' });
    }

    function itemRow(section, list, item, noun) {
      const row = el('li', item.checked ? 'wt-item done' : 'wt-item');
      const tick = checkbox(item.checked, `Done: ${item.text || noun}`, (checked) => {
        Planner.setChecked(item.id, checked);
        row.classList.toggle('done', checked);
      });
      const text = textBox('textarea', item.text, item.id, noun, (value) => {
        editItem(section.id, list, item.id, (i) => (i.text = value));
        showTagged();
      });
      const remove = removeButton(
        `rm-${item.id}`,
        noun.toLowerCase(),
        () => (text.value.trim() ? `Delete "${text.value.trim()}"?` : null),
        () => editSection(section.id, (s) => (s[list] = s[list].filter((i) => i.id !== item.id))),
        `add-${list === 'shots' ? (item.kind === 'broll' ? 'broll' : 'vlog') : 'tp'}-${section.id}`
      );
      row.append(tick, text, remove);
      return row;
    }

    function shotRow(section, shot, noun) {
      const row = itemRow(section, 'shots', shot, noun);

      const must = checkbox(shot.must_get, 'Must get', (value) => {
        editItem(section.id, 'shots', shot.id, (s) => (s.must_get = value));
        row.classList.toggle('must', value);
      });
      const role = keyed(el('select', 'wt-role'), `role-${shot.id}`);
      for (const [value, name] of ROLES) role.add(new Option(name, value));
      role.value = shot.role ?? '';
      role.setAttribute('aria-label', 'Shot tag');
      // One shot per tag: choosing it here takes it off any other.
      role.addEventListener('change', () => {
        const value = role.value || null;
        Planner.edit((doc) => {
          for (const other of doc.sections.flatMap((s) => s.shots)) {
            if (other.id === shot.id) other.role = value;
            else if (value && other.role === value) other.role = null;
          }
        });
        redraw(`role-${shot.id}`);
      });

      row.classList.toggle('must', !!shot.must_get);
      row.append(el('div', 'wt-extras', el('label', 'wt-must', must, 'Must get'), role));
      return row;
    }

    function itemList(section, heading, noun, rows, addKey, list, extra) {
      const add = button(`+ ${noun}`, addKey, () => {
        const id = Planner.newId(list === 'shots' ? 'sh' : 'tp');
        editSection(section.id, (s) => s[list].push({ id, text: '', ...extra, checked: false, checked_at: null }));
        redraw(id);
      });
      return el('div', 'wt-list', el('h3', '', heading), el('ul', '', ...rows), add);
    }

    function moveButton(section, index, step) {
      const up = step < 0;
      const node = button(up ? '↑' : '↓', `${up ? 'up' : 'down'}-${section.id}`, () => {
        Planner.edit((doc) => {
          const from = doc.sections.findIndex((s) => s.id === section.id);
          const to = from + step;
          if (from < 0 || to < 0 || to >= doc.sections.length) return;
          [doc.sections[from], doc.sections[to]] = [doc.sections[to], doc.sections[from]];
        });
        // At either end this button is now disabled, so focus its partner.
        const to = index + step;
        const atEnd = to === 0 || to === sections.length - 1;
        redraw(`${up !== atEnd ? 'up' : 'down'}-${section.id}`);
      }, { label: up ? 'Move section up' : 'Move section down' });
      node.disabled = up ? index === 0 : index === sections.length - 1;
      return node;
    }

    function card(section, index) {
      const name = textBox('input', section.name, section.id, 'Section name', (value) => {
        editSection(section.id, (s) => (s.name = value));
      });

      const duration = textBox(
        'input',
        section.target_sec ? formatDuration(section.target_sec) : '',
        `time-${section.id}`,
        'm:ss',
        (value) => {
          const sec = parseDuration(value);
          error.textContent = sec === undefined ? 'Not saved: use minutes (2.5) or m:ss (2:30).' : '';
          if (sec === undefined) return;
          editSection(section.id, (s) => {
            if (sec === null) delete s.target_sec;
            else s.target_sec = sec;
          });
          showBudget();
        }
      );
      duration.setAttribute('aria-label', 'Target duration, minutes or m:ss');
      duration.inputMode = 'decimal';
      // The number keypad on iPhone has no colon, so plain minutes work too.
      duration.addEventListener('change', () => {
        const sec = parseDuration(duration.value);
        if (sec) duration.value = formatDuration(sec);
      });
      const error = el('div', 'error-text');

      const remove = removeButton(
        `rm-${section.id}`,
        'section',
        () => `Delete section "${section.name || index + 1}" with its talking points, shots and transition note?`,
        () => Planner.edit((doc) => (doc.sections = doc.sections.filter((s) => s.id !== section.id))),
        'add-section'
      );

      const shots = (kind, heading, noun) =>
        itemList(
          section,
          heading,
          noun,
          section.shots.filter((s) => (s.kind === 'broll') === (kind === 'broll')).map((s) => shotRow(section, s, noun)),
          `add-${kind}-${section.id}`,
          'shots',
          { kind, must_get: false, role: null }
        );

      const transition = textBox('textarea', section.transition_note, `note-${section.id}`,
        'Line that leads into the next section', (value) => {
          editSection(section.id, (s) => (s.transition_note = value));
        });

      return el(
        'section',
        'wt-card',
        el('div', 'wt-head',
          el('span', 'wt-number', String(index + 1)),
          name,
          el('label', 'wt-time', 'Time', duration),
          el('div', 'wt-moves', moveButton(section, index, -1), moveButton(section, index, 1), remove)),
        error,
        itemList(
          section,
          'Talking points',
          'Talking point',
          section.talking_points.map((tp) => itemRow(section, 'talking_points', tp, 'Talking point')),
          `add-tp-${section.id}`,
          'talking_points'
        ),
        shots('vlog', 'Vlog shots', 'Vlog shot'),
        shots('broll', 'B-roll shots', 'B-roll shot'),
        el('div', 'wt-list', el('h3', '', 'Transition note'), transition)
      );
    }

    const addSection = button('+ Section', 'add-section', () => {
      const id = Planner.newId('s');
      Planner.edit((doc) => doc.sections.push({ id, name: '', transition_note: '', talking_points: [], shots: [] }));
      redraw(id);
    }, { className: 'wt-add-section' });

    const cards = sections.map(card);
    if (!cards.length) cards.push(el('div', 'empty-state', 'No sections yet.'));
    showBudget();
    showTagged();
    panel.replaceChildren(budget, tagged, ...cards, addSection);
    panel.querySelectorAll('textarea').forEach(grow);
  }

  Object.assign(render, { parseDuration, formatDuration, pace });
  Planner.registerTab('walkthrough', render);
})();

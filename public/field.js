// Field view (?view=field): what's needed while shooting, as a checklist. See
// the contract at the top of plan.js. Saving, batching and retrying ticks is
// Planner's job; this file only draws them.
(() => {
  // The bar mirrors the header's save state, which scrolls out of sight.
  let bar = null;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  const clock = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

  function item(entry, text, { tags = [], note } = {}) {
    const row = el('label', entry.must_get ? 'fd-item fd-must' : 'fd-item');
    const box = el('input', 'fd-box');
    box.type = 'checkbox';
    box.checked = !!entry.checked;
    box.addEventListener('change', () => {
      Planner.setChecked(entry.id, box.checked);
      showCount();
    });
    const body = el('span', 'fd-body');
    for (const tag of tags) body.append(el('span', 'fd-tag', tag));
    body.append(el('span', 'fd-text', text || '(no text)'));
    if (note) body.append(el('span', 'fd-note', note));
    row.append(box, body);
    return row;
  }

  function group(heading, rows) {
    if (!rows.length) return '';
    const wrap = el('div');
    wrap.append(el('h3', 'fd-group', heading), ...rows);
    return wrap;
  }

  const ROLES = { thumbnail_frame: 'Thumbnail frame', payoff_reaction: 'Payoff reaction' };

  function shot(entry) {
    const tags = [];
    if (entry.must_get) tags.push('Must get');
    // The default template's shots are named after their role already.
    if (ROLES[entry.role] && ROLES[entry.role] !== entry.text) tags.push(ROLES[entry.role]);
    return item(entry, entry.text, { tags });
  }

  function section(data, index) {
    const wrap = el('section', 'fd-section');
    const title = el('h2', 'fd-title', data.name || `Section ${index + 1}`);
    if (data.target_sec) title.append(el('span', 'fd-time', clock(data.target_sec)));
    const shots = (kind) => data.shots.filter((s) => (s.kind === 'broll') === (kind === 'broll')).map(shot);
    wrap.append(
      title,
      group('Talking points', data.talking_points.map((t) => item(t, t.text))),
      group('Vlog shots', shots('vlog')),
      group('B-roll', shots('broll'))
    );
    if (!data.talking_points.length && !data.shots.length) {
      wrap.append(el('p', 'fd-empty', 'Nothing to tick in this section.'));
    }
    if (data.transition_note) {
      const note = el('p', 'fd-transition');
      note.append(el('strong', '', 'Transition: '), data.transition_note);
      wrap.append(note);
    }
    return wrap;
  }

  function showCount() {
    const boxes = [...bar.panel.querySelectorAll('.fd-box')];
    bar.count.textContent = boxes.length ? `${boxes.filter((b) => b.checked).length} of ${boxes.length} done` : '';
  }

  function showState() {
    const source = qs('plan-save-state');
    const failed = source.classList.contains('failed');
    // A rejected request isn't queued any more, so only a reload helps. A
    // conflict is answered by the notice at the top of the page.
    const retrying = source.textContent.endsWith('Retrying…');
    const conflict = !qs('plan-conflict').hidden;
    bar.state.textContent = source.textContent;
    bar.state.className = `fd-state ${source.className}`;
    bar.action.hidden = !failed;
    bar.action.textContent = conflict ? 'See options' : retrying ? 'Retry now' : 'Reload';
    bar.action.onclick = () => {
      if (conflict) window.scrollTo({ top: 0, behavior: 'smooth' });
      else if (retrying) Planner.flush();
      else location.reload();
    };
  }

  function createBar(panel) {
    const wrap = el('div', 'fd-bar');
    const state = el('span', 'fd-state');
    const count = el('span', 'fd-count');
    const action = el('button', 'fd-action');
    action.type = 'button';
    wrap.append(state, action, count);
    bar = { panel, wrap, state, count, action };
    new MutationObserver(showState).observe(qs('plan-save-state'), {
      attributes: true,
      childList: true,
    });
  }

  Planner.registerTab('field', (panel) => {
    if (!bar) createBar(panel);
    const { hook_beats, sections } = Planner.plan.doc;

    const parts = [];
    if (hook_beats.length) {
      const hook = el('section', 'fd-section');
      hook.append(
        el('h2', 'fd-title', 'Hook'),
        ...hook_beats.map((beat) =>
          item(beat, beat.script || beat.label, {
            tags: beat.script && beat.label ? [beat.label] : [],
            note: beat.shot_note && `Shot: ${beat.shot_note}`,
          })
        )
      );
      parts.push(hook);
    }
    parts.push(...sections.map(section));
    if (!parts.length) {
      parts.push(el('div', 'empty-state', 'Nothing to film yet. Add hook beats and sections in the full editor.'));
    }

    panel.replaceChildren(...parts, bar.wrap);
    showCount();
    showState();
  });
})();

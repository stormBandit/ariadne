// ---------- Vlog Planner list (plans.html) ----------

const PLAN_STATUS_LIST = ['idea', 'planning', 'filming', 'editing', 'scheduled', 'live', 'archived'];
const NOW_STATUSES = ['filming', 'editing', 'scheduled'];

async function initPlans() {
  const form = qs('plan-form');
  const titleInput = qs('plan-title');
  const locationInput = qs('plan-location');
  const ideaInput = qs('plan-idea');
  const dateInput = qs('plan-date');
  const dialog = qs('plan-dialog');
  const formError = qs('plan-form-error');
  const search = qs('search');
  const errorBox = qs('plan-error');

  let plans = [];
  let statusFilter = 'active'; // 'active' = everything but archived
  let editingId = null;
  let busy = false;

  const capitalize = (word) => word[0].toUpperCase() + word.slice(1);

  async function reload() {
    plans = await api('/api/plans?status=all');
    render();
  }

  // Runs one write, then re-reads the list so the page always shows what was
  // actually saved. Ignores clicks while a write is in flight. Resolves true
  // if the write succeeded. A failure is reported in `errorTarget`.
  async function run(action, errorTarget = errorBox) {
    if (busy) return false;
    busy = true;
    errorBox.textContent = '';
    errorTarget.textContent = '';
    try {
      await action();
      await reload();
      return true;
    } catch (err) {
      errorTarget.textContent = err.message;
      render();
      return false;
    } finally {
      busy = false;
    }
  }

  const send = (path, method, body) => api(path, { method, body: body ? JSON.stringify(body) : undefined });

  // Opens the dialog empty to create a plan, or filled in to edit one.
  function openPlanDialog(plan) {
    editingId = plan ? plan.id : null;
    qs('plan-dialog-title').textContent = plan ? 'Edit plan' : 'Create plan';
    titleInput.value = plan?.working_title || '';
    locationInput.value = plan?.location || '';
    ideaInput.value = plan?.one_line_idea || '';
    dateInput.value = plan?.target_post_date || '';
    formError.textContent = '';
    qs('new-plan').hidden = !!plan;
    qs('new-idea').hidden = !!plan;
    qs('save-plan').hidden = !plan;
    dialog.showModal();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    // Pressing Enter submits with the first button, even when it's hidden.
    const status = e.submitter?.dataset.status || 'planning';
    const fields = {
      working_title: titleInput.value,
      location: locationInput.value,
      one_line_idea: ideaInput.value,
      target_post_date: dateInput.value,
    };
    const id = editingId;
    const saved = await run(
      () => (id ? send(`/api/plans/${id}`, 'PUT', fields) : send('/api/plans', 'POST', { ...fields, status })),
      formError
    );
    if (saved) dialog.close();
  });
  qs('create-plan').addEventListener('click', () => openPlanDialog(null));
  qs('cancel-plan').addEventListener('click', () => dialog.close());

  function button(label, className, onClick, ariaLabel) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `small ${className}`;
    el.textContent = label;
    if (ariaLabel) el.setAttribute('aria-label', ariaLabel);
    el.addEventListener('click', onClick);
    return el;
  }

  function textDiv(className, text) {
    const el = document.createElement('div');
    el.className = className;
    el.textContent = text;
    return el;
  }

  const planUrl = (plan) => `/plan?id=${encodeURIComponent(plan.id)}`;

  // The title is a real link, for keyboards and opening in a new tab.
  function titleDiv(plan) {
    const el = textDiv('row-title', '');
    const link = document.createElement('a');
    link.href = planUrl(plan);
    link.textContent = plan.working_title;
    el.appendChild(link);
    return el;
  }

  // A click anywhere else on a row or card opens the plan too.
  function openOnClick(element, plan) {
    element.addEventListener('click', (e) => {
      if (!e.target.closest('a, button, select, .drag-handle')) location.href = planUrl(plan);
    });
  }

  function dateLine(plan) {
    if (plan.status === 'live' && plan.actual_live_date) return `Live ${formatDate(plan.actual_live_date)}`;
    if (plan.target_post_date) return `Target ${formatDate(plan.target_post_date)}`;
    return '';
  }

  // `neighbours` is null for published plans, which aren't reorderable.
  function buildRow(plan, neighbours) {
    const row = document.createElement('div');
    row.className = 'plan-row';
    row.dataset.id = plan.id;

    if (neighbours) {
      const [previous, next] = neighbours;
      // For pointer and touch. Keyboards use the arrow buttons.
      const handle = textDiv('drag-handle', '⠿');
      handle.title = 'Drag to reorder';
      handle.setAttribute('aria-hidden', 'true');
      row.appendChild(handle);
      const moves = document.createElement('div');
      moves.className = 'plan-moves';
      const up = button(
        '↑',
        'secondary',
        () => run(() => send(`/api/plans/${plan.id}/move`, 'POST', { before_id: previous.id })),
        `Move ${plan.working_title} up`
      );
      const down = button(
        '↓',
        'secondary',
        () => run(() => send(`/api/plans/${plan.id}/move`, 'POST', { after_id: next.id })),
        `Move ${plan.working_title} down`
      );
      up.disabled = !previous;
      down.disabled = !next;
      moves.append(up, down);
      row.appendChild(moves);
    }

    const main = document.createElement('div');
    main.className = 'plan-main';
    main.appendChild(titleDiv(plan));
    const meta = document.createElement('div');
    meta.className = 'plan-meta';
    meta.appendChild(statusBadge(plan.status));
    for (const text of [plan.location, dateLine(plan), plan.disclosure_flag ? 'Disclosure' : '']) {
      if (!text) continue;
      // Separate elements, so the flex gap applies between them.
      const item = document.createElement('span');
      item.textContent = text;
      meta.appendChild(item);
    }
    main.appendChild(meta);
    if (plan.one_line_idea) main.appendChild(textDiv('row-date', plan.one_line_idea));
    row.appendChild(main);

    const actions = document.createElement('div');
    actions.className = 'plan-actions';
    const select = document.createElement('select');
    select.setAttribute('aria-label', `Status of ${plan.working_title}`);
    for (const status of PLAN_STATUS_LIST) select.add(new Option(capitalize(status), status));
    select.value = plan.status;
    select.addEventListener('change', () =>
      run(() => send(`/api/plans/${plan.id}`, 'PUT', { status: select.value }))
    );
    actions.append(
      select,
      button('Edit', 'secondary', () => openPlanDialog(plan)),
      button('Duplicate', 'secondary', () => run(() => send(`/api/plans/${plan.id}/duplicate`, 'POST'))),
      button('Delete', 'secondary', async () => {
        if (!(await confirmModal(`Delete "${plan.working_title}"? This can't be undone.`))) return;
        await run(() => send(`/api/plans/${plan.id}`, 'DELETE'));
      })
    );
    row.appendChild(actions);
    openOnClick(row, plan);
    return row;
  }

  // What's in flight right now, regardless of the search and filter below.
  function renderNowStrip() {
    const strip = qs('now-strip');
    strip.textContent = '';
    for (const plan of plans.filter((p) => NOW_STATUSES.includes(p.status))) {
      const card = document.createElement('div');
      card.className = 'now-card';
      card.appendChild(statusBadge(plan.status));
      card.appendChild(titleDiv(plan));
      const date = dateLine(plan);
      if (date) card.appendChild(textDiv('row-date', date));
      openOnClick(card, plan);
      strip.appendChild(card);
    }
  }

  function matches(plan) {
    if (statusFilter === 'active' ? plan.status === 'archived' : plan.status !== statusFilter) return false;
    const term = search.value.trim().toLowerCase();
    if (!term) return true;
    return [plan.working_title, plan.location, plan.region, plan.one_line_idea, plan.status, plan.keywords].some(
      (value) => (value || '').toLowerCase().includes(term)
    );
  }

  function render() {
    renderNowStrip();
    const shown = plans.filter(matches);
    const pipeline = shown.filter((p) => p.status !== 'live');
    // The pipeline is in running order; the back-catalogue is newest first.
    const published = shown
      .filter((p) => p.status === 'live')
      .sort((a, b) => (b.actual_live_date || '').localeCompare(a.actual_live_date || ''));

    const fill = (name, list, reorderable) => {
      qs(`${name}-section`).style.display = list.length ? '' : 'none';
      const container = qs(`${name}-list`);
      container.textContent = '';
      list.forEach((plan, i) => {
        container.appendChild(buildRow(plan, reorderable ? [list[i - 1], list[i + 1]] : null));
      });
    };
    // Archived plans aren't part of the running order.
    const archivedOnly = statusFilter === 'archived';
    qs('pipeline-heading').textContent = archivedOnly ? 'Archived' : 'Pipeline';
    fill('pipeline', pipeline, !archivedOnly);
    pipelineSort.option('disabled', archivedOnly);
    fill('published', published, false);

    const empty = qs('plans-empty');
    empty.style.display = shown.length ? 'none' : '';
    empty.textContent = plans.length ? 'No plans match your filters.' : 'No plans yet. Use Create Plan to start one.';
  }

  // Drag-and-drop on the pipeline, saved the same way as the arrow buttons:
  // relative to the neighbour it was dropped next to.
  const pipelineSort = Sortable.create(qs('pipeline-list'), {
    handle: '.drag-handle',
    animation: 150,
    delay: 150,
    delayOnTouchOnly: true,
    forceFallback: true, // the same drag behaviour in every browser
    onEnd: async ({ item, oldIndex, newIndex }) => {
      if (oldIndex === newIndex) return;
      const next = item.nextElementSibling;
      const body = next ? { before_id: next.dataset.id } : { after_id: item.previousElementSibling.dataset.id };
      // If nothing was saved, redraw so the screen doesn't show the new order.
      if (!(await run(() => send(`/api/plans/${item.dataset.id}/move`, 'POST', body)))) render();
    },
  });

  const filters = qs('status-filters');
  for (const value of ['active', ...PLAN_STATUS_LIST]) {
    const chip = button(capitalize(value), '', () => {
      statusFilter = value;
      filters.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip));
      render();
    });
    chip.className = value === statusFilter ? 'chip active' : 'chip';
    filters.appendChild(chip);
  }
  search.addEventListener('input', render);

  try {
    await reload();
  } catch (err) {
    errorBox.textContent = `Could not load plans: ${err.message}`;
  }
}

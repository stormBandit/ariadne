// ---------- Plan detail page (plan.html) ----------
//
// CONTRACT FOR TAB FILES (plan-<name>.js and field.js)
//
// Each file owns one tab: its .js, its .css and its panel. plan.html already
// loads them and has their chips, so a tab needs no edits to shared files.
// These are classic scripts sharing one global scope: wrap the file in an IIFE
// and prefix CSS classes. utils.js helpers (api, qs, confirmModal, statusBadge,
// formatDate, infoTip, compressImageToDataUrl) are available.
//
//   Planner.registerTab(name, render)
//     name: packaging | hook | walkthrough | prepublish | publish | field.
//     render(panel) rebuilds the panel from Planner.plan. It runs when the tab
//     is opened and after the plan is reloaded, never after a save, so typing
//     keeps its focus. It may be async.
//
//   Planner.plan
//     The loaded plan, as GET /api/plans/:id returns it: the columns
//     (working_title, status, target_length_sec, disclosure_flag, ...), doc,
//     titles, keywords, thumbnails (no images; use has_image and
//     Planner.url(`/thumbnails/${id}/image`) as an <img> src).
//     doc always has hook_beats, sections (each with talking_points and shots),
//     prepublish, description_draft and tags. Don't keep a reference to plan or
//     doc across renders: a reload replaces them.
//
//   Planner.edit((doc) => { ... })
//     The only way to change the document. Mutate doc synchronously; the save
//     is debounced, so call it on every keystroke. Extra fields are kept.
//     Give every new list item an id from Planner.newId.
//   Planner.newId(prefix)
//     A new stable item id. Prefixes: hb, s, tp, sh, pp.
//
//   Planner.setChecked(itemId, checked)
//     For checkboxes (hook beats, talking points, shots, prepublish). Updates
//     the item and saves it with PATCH /checks, which merges by id and so is
//     safe while the plan is being edited elsewhere.
//
//   Planner.saveFields({ field: value })
//     Changes plan columns (debounced PUT /api/plans/:id) and the header.
//     Don't send an empty working_title.
//
//   await Planner.request(method, subpath, body)
//     Any other call under /api/plans/:id, such as the titles, keywords and
//     thumbnails routes: Planner.request('POST', '/titles', { text }). Runs in
//     turn with the saves and shows in the indicator. Returns the parsed
//     response; throws an Error with .status, so show the message yourself. It
//     does not change Planner.plan: update the array, or call reload().
//
//   await Planner.flush()
//     Saves everything now. True if nothing is left unsaved. Call it before
//     anything that reads the plan on the server (export, duplicate, link).
//   await Planner.reload()
//     Re-reads the plan and re-renders the open tab. Unsaved edits are kept.
//   Planner.url(subpath)
//     '/api/plans/<id>' + subpath.
//
// Saves run one at a time. If the document changed elsewhere, saving it stops
// and the page asks which version to keep; nothing is overwritten silently.

const Planner = (() => {
  const EDIT_DELAY = 800;
  const CHECK_DELAY = 500;
  const RETRY_DELAYS = [2000, 5000, 15000, 30000];

  const renderers = {};
  let planId = null;
  let plan = null;
  let activeTab = null;

  // What still has to be saved.
  let docDirty = false;
  let fields = {};
  const checks = new Map(); // item id -> {id, checked, checked_at}

  let conflict = false;
  let errorMessage = '';
  let inFlight = 0;
  let timer = null;
  let retries = 0;
  let chain = Promise.resolve();

  const url = (subpath = '') => `/api/plans/${encodeURIComponent(planId)}${subpath}`;

  // utils.js api() drops the status and body, which conflicts need.
  async function send(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      const error = new Error(data?.error || `Request failed: ${res.status}`);
      error.status = res.status;
      error.body = data;
      throw error;
    }
    return data;
  }

  // Runs tasks one at a time, in the order they were asked for.
  function enqueue(task) {
    const result = chain.then(async () => {
      inFlight++;
      showState();
      try {
        return await task();
      } finally {
        inFlight--;
        showState();
      }
    });
    chain = result.catch(() => {});
    return result;
  }

  const unsaved = () => docDirty || checks.size > 0 || Object.keys(fields).length > 0;

  function showState() {
    const el = qs('plan-save-state');
    let text = 'Saved';
    let kind = '';
    if (conflict) [text, kind] = ['Not saved: changed elsewhere', 'failed'];
    else if (errorMessage) [text, kind] = [`Not saved: ${errorMessage}`, 'failed'];
    else if (inFlight) text = 'Saving…';
    else if (unsaved()) [text, kind] = ['Unsaved changes', 'unsaved'];
    el.textContent = text;
    el.className = `save-state ${kind}`;
    qs('plan-conflict').hidden = !conflict;
  }

  function schedule(delay) {
    clearTimeout(timer);
    timer = setTimeout(save, delay);
    showState();
  }

  // A rejected request (4xx) would be rejected again, so it isn't retried. A
  // network or server failure is.
  function failed(error) {
    const permanent = error.status >= 400 && error.status < 500;
    errorMessage = permanent ? error.message : `${error.message}. Retrying…`;
    if (!permanent) schedule(RETRY_DELAYS[Math.min(retries++, RETRY_DELAYS.length - 1)]);
    return permanent;
  }

  async function saveColumns() {
    const sending = fields;
    fields = {};
    try {
      await send('PUT', url(), sending);
      return true;
    } catch (error) {
      const rejected = failed(error);
      if (!rejected) fields = { ...sending, ...fields };
      return rejected;
    }
  }

  async function saveChecks() {
    const sending = [...checks.values()];
    checks.clear();
    let result;
    try {
      result = await send('PATCH', url('/checks'), sending);
    } catch (error) {
      const rejected = failed(error);
      // Anything ticked again while this was in flight is newer.
      if (!rejected) for (const check of sending) if (!checks.has(check.id)) checks.set(check.id, check);
      return rejected;
    }
    if (result.previous_version === plan.plan_version) {
      plan.plan_version = result.plan_version;
    } else if (docDirty) {
      conflict = true;
    } else {
      // Someone else changed the plan and there is nothing of ours to lose. If
      // this read fails, the old version makes the next save conflict.
      await fetchPlan().then(() => void renderTab(), () => {});
    }
    return true;
  }

  async function saveDoc() {
    docDirty = false; // edits made while this is in flight set it again
    try {
      const result = await send('PUT', url('/doc'), { base_version: plan.plan_version, doc: plan.doc });
      plan.plan_version = result.plan_version;
      return true;
    } catch (error) {
      docDirty = true;
      if (error.status === 409) conflict = true;
      else failed(error);
      return false;
    }
  }

  // Saves whatever is waiting. Columns and ticks still save during a conflict.
  function save() {
    clearTimeout(timer);
    return enqueue(async () => {
      errorMessage = '';
      for (;;) {
        let ok;
        if (Object.keys(fields).length) ok = await saveColumns();
        else if (checks.size) ok = await saveChecks();
        else if (docDirty && !conflict) ok = await saveDoc();
        else break;
        if (!ok) return;
        retries = 0;
      }
    });
  }

  async function flush() {
    await save();
    return !unsaved();
  }

  function normalize(doc) {
    doc.schema ??= 1;
    for (const list of ['hook_beats', 'sections', 'prepublish', 'tags']) doc[list] ??= [];
    for (const section of doc.sections) {
      section.talking_points ??= [];
      section.shots ??= [];
    }
    doc.description_draft ??= '';
    return doc;
  }

  function findItem(doc, id) {
    return [
      ...doc.hook_beats,
      ...doc.sections.flatMap((s) => [...s.talking_points, ...s.shots]),
      ...doc.prepublish,
    ].find((item) => item.id === id);
  }

  // Reads the plan and lays anything unsaved over it. Only call from a task.
  async function fetchPlan() {
    const fresh = await send('GET', url());
    normalize(fresh.doc);
    if (docDirty) {
      // Keep our document and its version, so saving it still conflicts.
      if (fresh.plan_version !== plan.plan_version) conflict = true;
      fresh.doc = plan.doc;
      fresh.plan_version = plan.plan_version;
    } else {
      for (const check of checks.values()) Object.assign(findItem(fresh.doc, check.id) ?? {}, check);
    }
    plan = Object.assign(fresh, fields);
    renderHeader();
  }

  // The tab is re-rendered outside the queue: a render may call request(), which
  // would otherwise wait behind the reload that is waiting for the render.
  const reload = () => enqueue(fetchPlan).then(renderTab);

  function edit(mutate) {
    mutate(plan.doc);
    docDirty = true;
    errorMessage = '';
    schedule(EDIT_DELAY);
  }

  function setChecked(id, checked) {
    const item = findItem(plan.doc, id);
    if (!item) return;
    const change = { checked, checked_at: checked ? new Date().toISOString() : null };
    Object.assign(item, change);
    checks.set(id, { id, ...change });
    errorMessage = '';
    schedule(CHECK_DELAY);
  }

  function saveFields(changes) {
    Object.assign(plan, changes);
    Object.assign(fields, changes);
    errorMessage = '';
    renderHeader();
    schedule(EDIT_DELAY);
  }

  // Not crypto.randomUUID: that needs HTTPS, and a phone testing over the local
  // network has only HTTP.
  function newId(prefix) {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  }

  const request = (method, subpath, body) => enqueue(() => send(method, url(subpath), body));

  function renderHeader() {
    qs('plan-heading-title').textContent = plan.working_title;
    qs('plan-status').replaceChildren(statusBadge(plan.status));
    document.title = `ariadne — ${plan.working_title}`;
  }

  async function renderTab() {
    const panel = document.querySelector(`[data-tab-panel="${activeTab}"]`);
    try {
      await renderers[activeTab]?.(panel);
    } catch (error) {
      console.error(error);
      qs('plan-error').textContent = `Could not show this tab: ${error.message}`;
    }
  }

  function showTab(name) {
    activeTab = name;
    qs('plan-error').textContent = '';
    for (const panel of document.querySelectorAll('[data-tab-panel]')) {
      panel.hidden = panel.dataset.tabPanel !== name;
    }
    for (const chip of document.querySelectorAll('#plan-tabs .chip')) {
      chip.classList.toggle('active', chip.dataset.tab === name);
      chip.setAttribute('aria-pressed', chip.dataset.tab === name);
    }
    return renderTab();
  }

  // Explicit choices only: these are the two ways out of a conflict. If either
  // fails, the conflict and our edits stay as they were.
  function resolveConflict(task) {
    clearTimeout(timer);
    return enqueue(async () => {
      errorMessage = '';
      await task();
    }).catch((error) => {
      qs('plan-error').textContent = `Could not do that: ${error.message}`;
    });
  }

  function loadTheirs() {
    resolveConflict(async () => {
      const mine = docDirty;
      docDirty = false;
      conflict = false;
      try {
        await fetchPlan();
      } catch (error) {
        docDirty = mine;
        conflict = true;
        throw error;
      }
      qs('plan-error').textContent = '';
      renderTab();
    });
  }

  function keepMine() {
    resolveConflict(async () => {
      plan.plan_version = (await send('GET', url())).plan_version;
      conflict = false;
      qs('plan-error').textContent = '';
    }).then(save);
  }

  async function init() {
    const params = new URLSearchParams(location.search);
    planId = params.get('id');
    const fieldView = params.get('view') === 'field';
    try {
      if (!planId) throw Object.assign(new Error(), { status: 404 });
      plan = await send('GET', url());
    } catch (error) {
      qs('plan-error').textContent =
        error.status === 404 ? 'That plan was not found.' : `Could not load the plan: ${error.message}`;
      return;
    }
    normalize(plan.doc);
    renderHeader();
    qs('plan-header').hidden = false;
    qs('plan-tabs').hidden = fieldView;

    const link = qs('view-link');
    link.textContent = fieldView ? 'Full editor' : 'Field view';
    link.href = `/plan?id=${encodeURIComponent(planId)}${fieldView ? '' : '&view=field'}`;
    qs('conflict-theirs').addEventListener('click', loadTheirs);
    qs('conflict-mine').addEventListener('click', keepMine);

    // Leaving the page: save now, and warn if something would be lost.
    link.addEventListener('click', async (e) => {
      e.preventDefault();
      await flush();
      location.href = link.href;
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && unsaved()) save();
    });
    window.addEventListener('beforeunload', (e) => {
      if (unsaved() || inFlight) e.preventDefault();
    });

    // The tab is kept in the URL, so a refresh stays on it.
    const chips = [...document.querySelectorAll('#plan-tabs .chip')];
    for (const chip of chips) {
      chip.addEventListener('click', () => {
        history.replaceState(null, '', `#${chip.dataset.tab}`);
        showTab(chip.dataset.tab);
      });
    }
    const wanted = location.hash.slice(1);
    showState();
    await showTab(fieldView ? 'field' : chips.some((c) => c.dataset.tab === wanted) ? wanted : 'overview');
  }

  return {
    get plan() {
      return plan;
    },
    registerTab: (name, render) => (renderers[name] = render),
    edit,
    setChecked,
    saveFields,
    newId,
    request,
    flush,
    reload,
    url,
    init,
  };
})();

// ---------- Overview tab ----------

(() => {
  const STATUSES = ['idea', 'planning', 'filming', 'editing', 'scheduled', 'live', 'archived'];

  // A labelled control that saves one column. `read` turns what was typed into
  // the stored value, or returns undefined to hold off saving.
  function field(label, column, control, { wide, show = (v) => v ?? '', read = (v) => v } = {}) {
    const wrap = document.createElement('label');
    wrap.className = wide ? 'plan-field wide' : 'plan-field';
    control.id = `ov-${column}`;
    control.value = show(Planner.plan[column]);
    const error = document.createElement('span');
    error.className = 'error-text';
    control.addEventListener(control.tagName === 'SELECT' ? 'change' : 'input', () => {
      const value = read(control.value);
      error.textContent = value === undefined ? `Not saved: check the ${label.toLowerCase()}.` : '';
      if (value !== undefined) Planner.saveFields({ [column]: value });
    });
    wrap.append(label, control, error);
    return wrap;
  }

  function input(type, attributes = {}) {
    const el = document.createElement('input');
    el.type = type;
    Object.assign(el, attributes);
    return el;
  }

  const textarea = () => document.createElement('textarea');

  Planner.registerTab('overview', (panel) => {
    const status = document.createElement('select');
    for (const value of STATUSES) status.add(new Option(value[0].toUpperCase() + value.slice(1), value));

    const grid = document.createElement('div');
    grid.className = 'plan-fields';
    grid.append(
      field('Working title', 'working_title', input('text'), {
        wide: true,
        read: (v) => v.trim() ? v : undefined,
      }),
      field('Location', 'location', input('text')),
      field('Region', 'region', input('text')),
      field('Status', 'status', status),
      // Typed in minutes, stored in seconds.
      field('Target length (minutes)', 'target_length_sec', input('number', { min: '0', step: '0.5' }), {
        show: (v) => (v == null ? '' : Math.round((v / 60) * 100) / 100),
        read: (v) => (v === '' ? null : Number(v) >= 0 ? Math.round(Number(v) * 60) : undefined),
      }),
      field('Target post date', 'target_post_date', input('date')),
      field('One-line idea', 'one_line_idea', input('text'), { wide: true }),
      field('Storyline 1: the surface mission', 'storyline_1', textarea(), { wide: true }),
      field('Storyline 2: the emotional thread', 'storyline_2', textarea(), { wide: true }),
      field('Audience note (core, casual or new)', 'audience_note', textarea(), { wide: true })
    );
    panel.replaceChildren(grid);
  });
})();

const initPlan = () => Planner.init();

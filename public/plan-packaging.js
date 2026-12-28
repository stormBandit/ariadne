// Packaging tab. See the contract at the top of plan.js.
//
// Keywords, titles and thumbnail concepts are rows with their own routes; the
// description, tags and edited chapters live in the plan document.
(() => {
  // YouTube's limits: developers.google.com/youtube/v3/docs/videos, and
  // support.google.com/youtube/answer/9884579 for chapters.
  const TITLE_MAX = 100;
  const DESCRIPTION_MAX = 5000;
  const TAGS_MAX = 500;
  const CHAPTERS_MIN = 3;
  const CHAPTER_MIN_SEC = 10;

  // The server's limit on a concept image's whole data URL.
  const IMAGE_MAX_CHARS = 51200;
  // Width, height and JPEG quality, tried in turn until the image fits.
  const IMAGE_STEPS = [
    [640, 360, 0.8], [640, 360, 0.65], [640, 360, 0.5], [480, 270, 0.65], [480, 270, 0.5],
    [400, 225, 0.5], [320, 180, 0.55], [320, 180, 0.4], [240, 135, 0.4],
  ];

  const TEXT_DELAY = 800;
  const RETRY_DELAY = 5000;

  // ---------- Pure helpers ----------

  const pad = (n) => String(n).padStart(2, '0');

  function timestamp(sec) {
    const h = Math.floor(sec / 3600);
    const rest = `${pad(Math.floor(sec / 60) % 60)}:${pad(sec % 60)}`;
    return h ? `${h}:${rest}` : rest;
  }

  // One line per walkthrough section, starting where the ones before it end.
  function deriveChapters(sections) {
    let start = 0;
    return sections
      .map((section, i) => {
        const line = `${timestamp(start)} ${section.name?.trim() || `Section ${i + 1}`}`;
        start += section.target_sec || 0;
        return line;
      })
      .join('\n');
  }

  // Why YouTube would not turn this text into chapters.
  function chapterProblems(text) {
    const starts = [];
    for (const line of text.split('\n')) {
      const match = /^\s*(?:(\d+):)?(\d{1,2}):(\d{2})(?!\d)/.exec(line);
      if (match) starts.push(Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]));
    }
    const problems = [];
    if (starts.length < CHAPTERS_MIN) problems.push(`YouTube needs at least ${CHAPTERS_MIN} chapters.`);
    if (starts.length && starts[0] !== 0) problems.push('The first chapter must start at 00:00.');
    if (starts.some((start, i) => i > 0 && start - starts[i - 1] < CHAPTER_MIN_SEC)) {
      problems.push(`Each chapter must start at least ${CHAPTER_MIN_SEC} seconds after the one before.`);
    }
    return problems;
  }

  const parseTags = (text) => text.split(/[,\n]/).map((t) => t.trim()).filter(Boolean);

  // YouTube counts a separator between tags, and quotes around a tag with spaces.
  const tagLength = (tags) =>
    tags.reduce((sum, t) => sum + t.length + (/\s/.test(t) ? 2 : 0), Math.max(0, tags.length - 1));

  // ---------- Saving rows ----------

  // Typing is collected per row and sent with PUT, one request at a time. These
  // outlive a re-render, so nothing typed is dropped when a tab is reopened.
  const savers = new Map(); // row path -> {pending, timer, busy, error}

  const errorId = (path) => `pk-error${path.replaceAll('/', '-')}`;

  function showRowError(path, message) {
    const el = qs(errorId(path));
    if (el) el.textContent = message;
  }

  function saveRow(path, changes, delay = TEXT_DELAY) {
    const saver = savers.get(path) ?? { pending: {}, error: '' };
    savers.set(path, saver);
    Object.assign(saver.pending, changes);
    clearTimeout(saver.timer);
    saver.timer = setTimeout(() => sendRow(path), delay);
  }

  async function sendRow(path) {
    const saver = savers.get(path);
    if (!saver || saver.busy || !Object.keys(saver.pending).length) return;
    clearTimeout(saver.timer);
    const sending = saver.pending;
    saver.pending = {};
    saver.busy = true;
    let delay = 0;
    try {
      await Planner.request('PUT', path, sending);
      saver.error = '';
    } catch (error) {
      const rejected = error.status >= 400 && error.status < 500;
      saver.error = `Not saved: ${error.message}${rejected ? '' : '. Retrying…'}`;
      if (!rejected) {
        saver.pending = { ...sending, ...saver.pending };
        delay = RETRY_DELAY;
      }
    }
    saver.busy = false;
    if (savers.get(path) !== saver) return; // the row was deleted
    showRowError(path, saver.error);
    if (Object.keys(saver.pending).length) saver.timer = setTimeout(() => sendRow(path), delay);
  }

  const sendNow = () => [...savers.keys()].forEach(sendRow);

  let listening = false;
  function listen() {
    if (listening) return;
    listening = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') sendNow();
    });
    window.addEventListener('beforeunload', (e) => {
      if (![...savers.values()].some((s) => Object.keys(s.pending).length)) return;
      sendNow();
      e.preventDefault();
    });
  }

  // ---------- DOM ----------

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  const button = (text, onclick, className = 'small secondary') =>
    el('button', { type: 'button', textContent: text, className, onclick });

  const labelled = (label, control, className = '') =>
    el('label', { className: `plan-field ${className}`.trim() }, label, control);

  function checkbox(label, checked, onchange) {
    const input = el('input', { type: 'checkbox', checked: Boolean(checked) });
    input.addEventListener('change', () => onchange(input.checked));
    return el('label', { className: 'pk-check' }, input, label);
  }

  const warning = () => el('div', { className: 'pk-warning', role: 'status' });

  const rowError = (path) =>
    el('div', { id: errorId(path), className: 'error-text', textContent: savers.get(path)?.error ?? '' });

  // A text box bound to one column of a row. `read` returns the value to store,
  // or undefined to hold off saving.
  function bound(row, path, column, control, read = (v) => v) {
    control.value = row[column] ?? '';
    control.addEventListener('input', () => {
      const value = read(control.value);
      if (value === undefined) {
        showRowError(path, `Not saved: check the ${column}.`);
        return;
      }
      showRowError(path, savers.get(path)?.error ?? '');
      row[column] = value;
      saveRow(path, { [column]: value });
    });
    control.addEventListener('change', () => sendRow(path));
    return control;
  }

  // One list of rows: keywords, titles or thumbnail concepts. `card` builds a
  // row, `addControls` the way to add one.
  function partList({ title, part, hint, card, addControls, summary }) {
    const list = el('div');
    const note = warning();
    const error = el('div', { className: 'error-text', role: 'alert' });
    const rows = () => Planner.plan[part];

    function update() {
      note.textContent = summary?.(rows()) ?? '';
    }

    function draw() {
      list.replaceChildren(
        ...rows().map((row) => {
          const path = `/${part}/${row.id}`;
          return card(row, path, {
            update,
            draw,
            remove: () => remove(row, path),
          });
        })
      );
      if (!rows().length) list.append(el('p', { className: 'pk-hint', textContent: 'None yet.' }));
      update();
    }

    async function add(body) {
      error.textContent = '';
      try {
        const row = await Planner.request('POST', `/${part}`, body);
        if (!rows().some((r) => r.id === row.id)) rows().push(row);
        draw();
        return true;
      } catch (e) {
        error.textContent = `Could not add: ${e.message}`;
        return false;
      }
    }

    async function remove(row, path) {
      if (!(await confirmModal('Delete this? This cannot be undone.'))) return;
      error.textContent = '';
      clearTimeout(savers.get(path)?.timer);
      savers.delete(path);
      try {
        await Planner.request('DELETE', path);
      } catch (e) {
        if (e.status !== 404) {
          error.textContent = `Could not delete: ${e.message}`;
          return;
        }
      }
      const index = rows().findIndex((r) => r.id === row.id);
      if (index >= 0) rows().splice(index, 1);
      draw();
    }

    draw();
    return el(
      'section',
      { className: 'section' },
      el('h2', { textContent: title }),
      el('p', { className: 'pk-hint', textContent: hint }),
      list,
      note,
      addControls(add),
      error
    );
  }

  // A text box and button that add a row from what was typed.
  const addForm = (placeholder, column, maxLength) => (add) => {
    const input = el('input', { type: 'text', placeholder, maxLength, ariaLabel: placeholder });
    const submit = el('button', { type: 'submit', textContent: 'Add' });
    const form = el('form', { className: 'pk-add' }, input, submit);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!input.value.trim() || submit.disabled) return;
      submit.disabled = true;
      if (await add({ [column]: input.value })) input.value = '';
      submit.disabled = false;
    });
    return form;
  };

  // ---------- Keywords ----------

  function keywordCard(row, path, { draw, remove }) {
    const text = (label, column, props, read, className) =>
      labelled(label, bound(row, path, column, el('input', { type: 'text', ...props }), read), className);
    const anchor = checkbox('Anchor keyword', row.is_anchor, (on) => {
      // Only one anchor: the server clears the others, so mirror that here.
      for (const other of Planner.plan.keywords) other.is_anchor = 0;
      row.is_anchor = on ? 1 : 0;
      saveRow(path, { is_anchor: on }, 0);
      draw();
    });
    return el(
      'div',
      { className: row.is_anchor ? 'pk-card pk-flagged' : 'pk-card' },
      el(
        'div',
        { className: 'pk-keyword' },
        text('Keyword', 'keyword', { maxLength: 200 }, (v) => (v.trim() ? v : undefined), 'pk-grow'),
        text('Score (0-100)', 'score', { inputMode: 'numeric' }, (v) => {
          if (v.trim() === '') return null;
          return /^\d+$/.test(v.trim()) && Number(v) <= 100 ? Number(v) : undefined;
        }),
        text('Search volume', 'volume', { maxLength: 100 }),
        text('Competition', 'competition', { maxLength: 100 }),
        text('Notes', 'notes', { maxLength: 2000 }, undefined, 'pk-full')
      ),
      el('div', { className: 'pk-actions' }, anchor, button('Delete', remove)),
      rowError(path)
    );
  }

  // ---------- Titles ----------

  function titleCard(row, path, { update, draw, remove }) {
    const input = bound(row, path, 'text', el('input', { type: 'text', maxLength: 500 }), (v) =>
      v.trim() ? v : undefined
    );
    input.ariaLabel = 'Title';
    const count = el('span', { className: 'pk-count' });
    const showCount = () => {
      const long = input.value.length > TITLE_MAX;
      const brackets = /[<>]/.test(input.value);
      count.textContent = `${input.value.length}/${TITLE_MAX}${long ? ' too long for YouTube' : ''}${
        brackets ? ' YouTube does not allow < or >' : ''
      }`;
      count.classList.toggle('pk-bad', long || brackets);
    };
    input.addEventListener('input', showCount);
    showCount();
    const candidate = checkbox('Test candidate', row.is_test_candidate, (on) => {
      row.is_test_candidate = on ? 1 : 0;
      saveRow(path, { is_test_candidate: on }, 0);
      draw();
    });
    return el(
      'div',
      { className: row.is_test_candidate ? 'pk-card pk-flagged' : 'pk-card' },
      input,
      el('div', { className: 'pk-actions' }, candidate, count, button('Delete', remove)),
      rowError(path)
    );
  }

  const titleSummary = (rows) => {
    const flagged = rows.filter((r) => r.is_test_candidate).length;
    return flagged > 2 ? `${flagged} titles are flagged. Pick one or two to test.` : '';
  };

  // ---------- Thumbnail concepts ----------

  async function shrinkImage(file) {
    for (const [width, height, quality] of IMAGE_STEPS) {
      const dataUrl = await compressImageToDataUrl(file, width, height, quality);
      if (dataUrl.length <= IMAGE_MAX_CHARS) return dataUrl;
    }
    throw new Error('that image cannot be made small enough');
  }

  function thumbnailCard(row, path, { draw, remove }) {
    const status = el('div', { className: 'pk-hint', role: 'status' });
    const error = el('div', { className: 'error-text', role: 'alert' });
    const file = el('input', { type: 'file', accept: 'image/*', hidden: true });
    const upload = button(row.has_image ? 'Replace image' : 'Upload image', () => file.click());

    async function setImage(dataUrl) {
      const saved = await Planner.request('PUT', path, { image_data: await dataUrl });
      row.has_image = saved.has_image;
      row.image_version = Date.now();
      draw();
    }

    async function run(label, task) {
      status.textContent = label;
      error.textContent = '';
      upload.disabled = true;
      try {
        await task();
      } catch (e) {
        error.textContent = `Image not saved: ${e.message}`;
        status.textContent = '';
        upload.disabled = false;
      }
    }

    file.addEventListener('change', () => {
      const [chosen] = file.files;
      file.value = ''; // so choosing the same file again still counts
      if (chosen) run('Uploading…', () => setImage(shrinkImage(chosen)));
    });

    const image = row.has_image
      ? el('img', {
          className: 'pk-image',
          src: Planner.url(`${path}/image`) + (row.image_version ? `?v=${row.image_version}` : ''),
          alt: row.overlay_text || 'Thumbnail concept',
        })
      : el('div', { className: 'pk-image pk-no-image', textContent: 'No image' });

    const score = el('span', { className: 'pk-count' });
    const elements = [
      ['has_faces', 'Faces'],
      ['has_text_or_arrow', 'Text or arrow'],
      ['has_clear_subject', 'Clear subject'],
    ];
    const showScore = () => {
      const count = elements.filter(([column]) => row[column]).length;
      score.textContent = `${count}/3 elements`;
      score.classList.toggle('pk-good', count === 3);
    };
    const checks = elements.map(([column, label]) =>
      checkbox(label, row[column], (on) => {
        row[column] = on ? 1 : 0;
        saveRow(path, { [column]: on }, 0);
        showScore();
      })
    );
    showScore();

    const candidate = checkbox('Test candidate', row.is_test_candidate, (on) => {
      // One concept is the one to shoot: flagging it unflags the rest.
      for (const other of on ? Planner.plan.thumbnails : []) {
        if (other === row || !other.is_test_candidate) continue;
        other.is_test_candidate = 0;
        saveRow(`/thumbnails/${other.id}`, { is_test_candidate: false }, 0);
      }
      row.is_test_candidate = on ? 1 : 0;
      saveRow(path, { is_test_candidate: on }, 0);
      draw();
    });

    const overlay = bound(row, path, 'overlay_text', el('input', { type: 'text', maxLength: 500 }));

    return el(
      'div',
      { className: row.is_test_candidate ? 'pk-card pk-flagged' : 'pk-card' },
      el(
        'div',
        { className: 'pk-thumb' },
        el(
          'div',
          {},
          image,
          el(
            'div',
            { className: 'pk-actions' },
            upload,
            ...(row.has_image
              ? [
                  button('Remove image', async () => {
                    if (!(await confirmModalWith('Remove this image?', 'Remove'))) return;
                    run('Removing…', () => setImage(null));
                  }),
                ]
              : [])
          ),
          status,
          error,
          file
        ),
        el(
          'div',
          {},
          labelled('Overlay text', overlay),
          el('div', { className: 'pk-actions' }, ...checks, score),
          el('div', { className: 'pk-actions' }, candidate, button('Delete concept', remove))
        )
      ),
      rowError(path)
    );
  }

  const addThumbnail = (add) => {
    const control = button('Add concept', async () => {
      control.disabled = true;
      await add({});
      control.disabled = false;
    }, '');
    return el('div', { className: 'pk-add' }, control);
  };

  // ---------- Description, tags and chapters ----------

  function copyButton(source) {
    const control = button('Copy', async () => {
      try {
        await navigator.clipboard.writeText(source.value);
      } catch {
        // No clipboard API over plain http, such as a phone on the local network.
        source.select();
        if (!document.execCommand('copy')) return;
      }
      control.textContent = 'Copied!';
      setTimeout(() => (control.textContent = 'Copy'), 1200);
    });
    return control;
  }

  function textSection(title, hint, control, ...extra) {
    control.ariaLabel = title;
    return el(
      'section',
      { className: 'section plan-field' },
      el('h2', { textContent: title }),
      el('p', { className: 'pk-hint', textContent: hint }),
      control,
      ...extra
    );
  }

  function descriptionSection() {
    const box = el('textarea', { rows: 8, value: Planner.plan.doc.description_draft });
    const count = el('span', { className: 'pk-count' });
    const showCount = () => {
      const long = box.value.length > DESCRIPTION_MAX;
      const brackets = /[<>]/.test(box.value);
      count.textContent = `${box.value.length}/${DESCRIPTION_MAX}${brackets ? ' YouTube does not allow < or >' : ''}`;
      count.classList.toggle('pk-bad', long || brackets);
    };
    box.addEventListener('input', () => {
      Planner.edit((doc) => (doc.description_draft = box.value));
      showCount();
    });
    showCount();
    return textSection(
      'Description draft',
      'Chapters are not added for you: copy them from below.',
      box,
      el('div', { className: 'pk-actions' }, copyButton(box), count)
    );
  }

  function tagsSection() {
    const box = el('textarea', { rows: 3, value: Planner.plan.doc.tags.join(', ') });
    const count = el('span', { className: 'pk-count' });
    const showCount = (tags) => {
      const length = tagLength(tags);
      count.textContent = `${tags.length} tags, ${length}/${TAGS_MAX} characters`;
      count.classList.toggle('pk-bad', length > TAGS_MAX);
    };
    box.addEventListener('input', () => {
      const tags = parseTags(box.value);
      Planner.edit((doc) => (doc.tags = tags));
      showCount(tags);
    });
    showCount(Planner.plan.doc.tags);
    return textSection(
      'Tags',
      'Separate tags with commas.',
      box,
      el('div', { className: 'pk-actions' }, copyButton(box), count)
    );
  }

  // Chapters follow the walkthrough until they are edited. The edited text is
  // kept as doc.chapters; without it they are worked out each time.
  function chaptersSection() {
    const derived = deriveChapters(Planner.plan.doc.sections);
    const box = el('textarea', { rows: 8, value: Planner.plan.doc.chapters ?? derived });
    const source = el('p', { className: 'pk-hint' });
    const note = warning();
    const reset = button('Reset to walkthrough', async () => {
      if (!(await confirmModalWith('Replace your edited chapters with the walkthrough ones?', 'Replace'))) return;
      Planner.edit((doc) => delete doc.chapters);
      box.value = derived;
      show();
    });
    function show() {
      const edited = Planner.plan.doc.chapters !== undefined;
      source.textContent = edited
        ? 'Edited by you. Changes to the walkthrough no longer update these.'
        : 'Made from the walkthrough section names and lengths. Edit them here if you need to.';
      reset.hidden = !edited;
      note.textContent = chapterProblems(box.value).join(' ');
    }
    box.addEventListener('input', () => {
      Planner.edit((doc) => {
        if (box.value === derived || !box.value.trim()) delete doc.chapters;
        else doc.chapters = box.value;
      });
      show();
    });
    show();
    const section = textSection(
      'Chapters',
      '',
      box,
      note,
      el('div', { className: 'pk-actions' }, copyButton(box), reset)
    );
    section.children[1].replaceWith(source);
    return section;
  }

  // confirmModal's button says Delete; borrow it under another name.
  async function confirmModalWith(message, label) {
    const confirm = qs('confirm-modal-confirm');
    const original = confirm.textContent;
    confirm.textContent = label;
    try {
      return await confirmModal(message);
    } finally {
      confirm.textContent = original;
    }
  }

  function render(panel) {
    listen();
    panel.replaceChildren(
      partList({
        title: 'Keyword research',
        part: 'keywords',
        hint: 'Tick the anchor: the one keyword this video is built around.',
        card: keywordCard,
        addControls: addForm('New keyword', 'keyword', 200),
      }),
      partList({
        title: 'A/B title variants',
        part: 'titles',
        hint: 'List candidates, then flag the one or two to test.',
        card: titleCard,
        addControls: addForm('New title', 'text', 500),
        summary: titleSummary,
      }),
      partList({
        title: 'Thumbnail concepts',
        part: 'thumbnails',
        hint: 'Check each for the three elements, then flag the one to shoot and test.',
        card: thumbnailCard,
        addControls: addThumbnail,
      }),
      descriptionSection(),
      tagsSection(),
      chaptersSection()
    );
  }

  render.helpers = { timestamp, deriveChapters, chapterProblems, parseTags, tagLength };
  Planner.registerTab('packaging', render);
})();

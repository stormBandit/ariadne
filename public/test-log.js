// ---------- Test log (test-log.html) ----------

const SOURCE_LABELS = {
  youtube: 'YouTube Test & Compare',
  thumbnailtest: 'ThumbnailTest',
  tubebuddy: 'TubeBuddy',
  vidiq: 'vidIQ',
  other: 'Other',
};

async function initTestLog() {
  const form = qs('log-form');
  const options = qs('log-options');
  const bulkText = qs('bulk-text');
  const importButton = qs('bulk-import');
  let busy = false;

  function el(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  const sourceLabel = (source) => SOURCE_LABELS[source] || 'Source not recorded';

  function addOption() {
    const n = options.children.length + 1;
    const row = el('div', 'log-option');
    const value = el('input');
    value.type = 'text';
    value.placeholder = n === 1 ? 'Original' : `Option ${n}`;
    value.setAttribute('aria-label', `Option ${n}`);
    const score = el('input');
    score.type = 'number';
    score.min = '0';
    score.max = '100';
    score.step = 'any';
    score.placeholder = 'Score %';
    score.setAttribute('aria-label', `Score ${n}`);
    row.append(value, score);
    options.appendChild(row);
  }

  function resetForm() {
    options.textContent = '';
    addOption();
    addOption();
    qs('log-traits').value = '';
    qs('log-result').value = '';
  }

  // Runs one request at a time; a failure is shown in `errorBox`.
  async function run(errorBox, action) {
    if (busy) return;
    busy = true;
    errorBox.textContent = '';
    try {
      await action();
    } catch (err) {
      errorBox.textContent = err.message;
    } finally {
      busy = false;
    }
  }

  const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });

  function summaryGroup(heading, lines) {
    const group = el('div', 'summary-group');
    group.appendChild(el('h3', '', heading));
    const list = el('ul');
    for (const line of lines) list.appendChild(el('li', '', line));
    group.appendChild(list);
    return group;
  }

  function renderSummary(s) {
    const box = qs('summary');
    box.textContent = '';
    if (!s.finished) {
      box.appendChild(el('div', 'empty-state', 'Nothing to roll up yet. Log a finished test below.'));
      return;
    }
    const totals = [`${s.winners} of ${s.finished} finished tests had a clear winner`];
    if (s.winners) totals.push(`The original (first option) won ${s.original_wins} of ${s.winners}`);
    for (const row of s.by_type) totals.push(`${row.name === 'title' ? 'Titles' : 'Thumbnails'}: ${row.winners} of ${row.tests} had a winner`);
    box.appendChild(summaryGroup('Overall', totals));
    if (s.title_traits.length) {
      box.appendChild(
        summaryGroup(
          'Title patterns (tests where only some options had it)',
          s.title_traits.map((t) => `${t.name}: won ${t.won} of ${t.compared}`)
        )
      );
    }
    if (s.winner_tags.length) {
      box.appendChild(
        summaryGroup(
          'Your reasons for winners',
          s.winner_tags.map((t) => `${t.name} (${t.test_type}): ${t.wins} ${t.wins === 1 ? 'win' : 'wins'}`)
        )
      );
    }
    box.appendChild(
      summaryGroup('By source', s.by_source.map((r) => `${sourceLabel(r.name)}: ${r.winners} of ${r.tests} had a winner`))
    );
    box.appendChild(el('p', 'hint', 'With only a few tests, treat these as hints rather than rules.'));
  }

  function renderTest(test) {
    const card = el('div', 'test-card log-card');
    const top = el('div', 'test-card-top');
    const link = el('a', '', test.video_title);
    link.href = `/content?id=${encodeURIComponent(test.content_id)}`;
    let state = test.winner_index !== null ? 'Winner' : 'No clear winner';
    if (!test.end_date) state = 'Running';
    top.append(link, el('span', `badge ${test.winner_index !== null ? 'live' : 'draft'}`, state));
    card.appendChild(top);
    const kind = test.test_type === 'title' ? 'Title' : 'Thumbnail';
    const when = test.end_date ? `ended ${formatDate(test.end_date)}` : 'no end date';
    card.appendChild(el('div', 'test-card-dates', `${kind} · ${sourceLabel(test.source)} · ${when}`));
    test.variants.forEach((variant, i) => {
      const won = i === test.winner_index;
      const row = el('div', won ? 'test-variant won' : 'test-variant');
      const value = el('span');
      if (test.test_type === 'thumbnail' && isImageValue(variant.value)) {
        const img = el('img');
        img.src = variant.value;
        img.alt = won ? 'Winning thumbnail' : `Thumbnail option ${i + 1}`;
        value.appendChild(img);
      } else value.textContent = variant.value;
      if (won) value.prepend('✓ ');
      row.append(value, el('span', 'share', variant.watch_time_share === null ? '—' : `${variant.watch_time_share}%`));
      card.appendChild(row);
    });
    if (test.winner_traits) card.appendChild(el('div', 'test-card-dates', `Why: ${test.winner_traits}`));
    if (test.notes) card.appendChild(el('div', 'test-card-dates', test.notes));
    const actions = el('div', 'test-card-actions');
    const remove = el('button', 'small secondary', 'Delete');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      if (!(await confirmModal("Delete this test? This can't be undone."))) return;
      await run(qs('page-error'), async () => {
        await api(`/api/tests/${test.id}`, { method: 'DELETE' });
        await reload();
      });
    });
    actions.appendChild(remove);
    card.appendChild(actions);
    return card;
  }

  async function reload() {
    const { tests, summary } = await api('/api/test-log');
    renderSummary(summary);
    const list = qs('log-list');
    list.textContent = '';
    if (!tests.length) list.appendChild(el('div', 'empty-state', 'No tests yet.'));
    for (const test of tests) list.appendChild(renderTest(test));
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    qs('log-status').textContent = '';
    run(qs('log-error'), async () => {
      await post('/api/test-log', {
        video: qs('log-video').value,
        test_type: qs('log-type').value,
        source: qs('log-source').value,
        end_date: qs('log-date').value,
        result: qs('log-result').value,
        winner_traits: qs('log-traits').value,
        variants: [...options.children].map((row) => {
          const [value, score] = row.querySelectorAll('input');
          return { value: value.value, score: score.value };
        }),
      });
      // Video, type, source and date stay put, ready for the next result.
      resetForm();
      qs('log-status').textContent = 'Saved.';
      await reload();
    });
  });
  qs('add-option').addEventListener('click', () => {
    if (options.children.length < 10) addOption();
  });

  // Import is only enabled for text that has just passed Check.
  function preview(dryRun) {
    importButton.disabled = true;
    run(qs('bulk-error'), async () => {
      const list = qs('bulk-preview');
      list.textContent = '';
      const sent = bulkText.value;
      const { rows, imported } = await post('/api/test-log/import', { text: sent, dry_run: dryRun });
      if (imported) {
        bulkText.value = '';
        list.appendChild(el('li', '', `Imported ${imported} ${imported === 1 ? 'test' : 'tests'}.`));
        await reload();
        return;
      }
      for (const { line, error, entry } of rows) {
        const summary = entry
          ? `${entry.video_title} — ${entry.test_type}, ${sourceLabel(entry.source)}, ${entry.variants.length} options, ${
              entry.status === 'conclusive' ? 'has a winner' : 'no clear winner'
            }`
          : error;
        list.appendChild(el('li', error ? 'bad' : '', `Line ${line}: ${summary}`));
      }
      if (rows.some((r) => r.error)) qs('bulk-error').textContent = 'Fix the lines in red, then check again. Nothing was saved.';
      else importButton.disabled = bulkText.value !== sent;
    });
  }
  qs('bulk-check').addEventListener('click', () => preview(true));
  importButton.addEventListener('click', () => preview(false));
  bulkText.addEventListener('input', () => {
    importButton.disabled = true;
  });

  for (const [value, label] of Object.entries(SOURCE_LABELS)) qs('log-source').add(new Option(label, value));
  const now = new Date();
  qs('log-date').value = new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  resetForm();

  try {
    const videos = await api('/api/content');
    const select = qs('log-video');
    select.add(new Option(videos.length ? 'Choose a video…' : 'No videos yet, sync first', ''));
    for (const video of videos) select.add(new Option(video.title, video.video_id));
    await reload();
  } catch (err) {
    qs('page-error').textContent = `Could not load the test log: ${err.message}`;
  }
}

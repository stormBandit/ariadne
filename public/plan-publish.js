// Publish tab: link the plan to its video, compare plan with result, and turn
// flagged candidates into a test. See the contract at the top of plan.js.
(() => {
  // Kept across re-renders, which every action here causes.
  let notice = '';

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter((child) => child !== null && child !== ''));
    return node;
  }

  const section = (title, ...children) => el('section', { className: 'pb-section' }, el('h2', {}, title), ...children);
  const hint = (text) => el('p', { className: 'pb-hint' }, text);
  const sameText = (a, b) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

  // The date where the creator is, not the UTC one.
  function today() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }

  // Runs one change on the server, then re-reads the plan and redraws.
  async function act(button, task, done = '') {
    button.disabled = true;
    notice = '';
    try {
      if (!(await Planner.flush())) throw new Error('save your other changes first');
      await task();
      notice = done;
      await Planner.reload();
    } catch (error) {
      button.disabled = false;
      qs('pb-error').textContent = `Could not do that: ${error.message}`;
    }
  }

  function button(text, onClick, className = '') {
    const node = el('button', { type: 'button', textContent: text, className });
    node.addEventListener('click', () => onClick(node));
    return node;
  }

  const link = (videoId) => Planner.request('POST', '/link', { video_id: videoId });

  function picker(videos) {
    if (!videos.length) {
      return section(
        'Link to the published video',
        hint('There are no unlinked videos. Sync from the Videos page after uploading, then come back.')
      );
    }
    const search = el('input', { type: 'search', placeholder: 'Filter videos by title' });
    search.setAttribute('aria-label', 'Filter videos by title');
    const select = el('select', { id: 'pb-video' });
    select.setAttribute('aria-label', 'Video to link');
    const submit = button('Link video', (b) => act(b, () => link(select.value), 'Linked.'));
    function fill() {
      const wanted = search.value.trim().toLocaleLowerCase();
      const shown = videos.filter((v) => v.title.toLocaleLowerCase().includes(wanted));
      select.replaceChildren(
        ...shown.map((v) => {
          const notes = [
            formatDate(v.publish_date),
            v.video_type === 'short' ? 'Short' : '',
            v.status === 'live' ? '' : 'not public',
            v.title_matches ? 'title matches' : '',
          ].filter(Boolean);
          return new Option(`${v.title} (${notes.join(', ')})`, v.video_id);
        })
      );
      submit.disabled = !shown.length;
    }
    search.addEventListener('input', fill);
    fill();
    return section(
      'Link to the published video',
      hint('Linking sets the plan to Live (or Scheduled if the video is not public yet) and records the live date.'),
      el('div', { className: 'pb-picker' }, search, select, submit)
    );
  }

  function linkedCard(video, plan) {
    const thumb = video.thumbnail_url ? el('img', { className: 'pb-thumb', src: video.thumbnail_url, alt: '' }) : null;
    const unlink = button(
      'Unlink',
      async (b) => {
        // The shared dialog's button says Delete, which this isn't.
        const confirm = qs('confirm-modal-confirm');
        const label = confirm.textContent;
        confirm.textContent = 'Unlink';
        const yes = await confirmModal(
          'Unlink this video? The live date is cleared and a Live plan goes back to Editing. The video and its tests are kept.'
        );
        confirm.textContent = label;
        if (yes) await act(b, () => Planner.request('DELETE', '/link'), 'Unlinked.');
      },
      'small secondary'
    );
    const behind = video.status === 'live' && plan.status !== 'live';
    return section(
      'Linked video',
      el(
        'div',
        { className: 'pb-video' },
        thumb,
        el(
          'div',
          {},
          el('p', {}, video.title),
          hint([formatDate(video.publish_date), video.status === 'live' ? 'public' : 'not public yet'].filter(Boolean).join(', '))
        )
      ),
      behind ? hint('This video is public but the plan is not marked live.') : null,
      el(
        'div',
        { className: 'pb-row' },
        behind ? button('Mark as live', (b) => act(b, () => link(video.video_id), 'Marked as live.'), 'small') : null,
        el('a', {
          className: 'button small secondary',
          href: `/content?id=${encodeURIComponent(video.video_id)}`,
          textContent: 'Open video page',
        }),
        unlink
      )
    );
  }

  function timing(days) {
    if (days === null) return 'Needs both dates';
    if (days === 0) return 'On the target day';
    const count = `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'}`;
    return `${count} ${days > 0 ? 'late' : 'early'}`;
  }

  function comparison(plan, video, days) {
    const facts = el('dl', { className: 'pb-facts' });
    const add = (label, value) => facts.append(el('dt', {}, label), el('dd', {}, value));
    add('Target post date', formatDate(plan.target_post_date) || 'Not set');
    if (video) {
      const actual = el('input', { type: 'date', value: plan.actual_live_date ?? '' });
      actual.setAttribute('aria-label', 'Actual live date');
      actual.addEventListener('change', () =>
        act(actual, () => Planner.request('PUT', '', { actual_live_date: actual.value || null }))
      );
      add('Actual live date', actual);
    } else {
      add('Actual live date', formatDate(plan.actual_live_date) || 'Not live yet');
    }
    add('Schedule', timing(days));
    add('Working title', plan.working_title);
    if (video) {
      const planned = plan.titles.find((t) => sameText(t.text, video.title));
      add('Published title', video.title);
      add(
        'Title as planned?',
        planned
          ? 'Yes, it is one of the planned titles'
          : sameText(plan.working_title, video.title)
            ? 'Yes, it is the working title'
            : 'No, it differs from every planned title'
      );
    }
    return section('Plan vs actual', facts);
  }

  function promoter(type, plan, video, tests) {
    const isTitle = type === 'title';
    const flagged = (isTitle ? plan.titles : plan.thumbnails).filter(
      (c) => c.is_test_candidate && (isTitle || c.has_image)
    );
    const needed = isTitle ? 2 : 1;
    const items = isTitle
      ? el('ul', { className: 'pb-list' }, ...flagged.map((t) => el('li', {}, t.text)))
      : el(
          'div',
          { className: 'pb-row' },
          ...flagged.map((t) =>
            el('img', {
              className: 'pb-thumb',
              src: Planner.url(`/thumbnails/${t.id}/image`),
              alt: t.overlay_text || 'Thumbnail concept',
            })
          )
        );
    const create = button(
      isTitle ? 'Create title test' : 'Create thumbnail test',
      (b) =>
        act(
          b,
          () => Planner.request('POST', '/promote-test', { test_type: type, start_date: today() }),
          'Test created. It is on the video page under its tests.'
        ),
      'small'
    );
    create.disabled = !video || flagged.length < needed;
    const reason = !video
      ? 'Link the video first.'
      : flagged.length < needed
        ? `Flag at least ${needed} ${isTitle ? 'titles' : 'thumbnail concept with an image'} on the Packaging tab.`
        : '';
    const existing = tests
      .filter((t) => t.test_type === type)
      .map((t) =>
        el(
          'li',
          {},
          `${t.variants} variant${t.variants === 1 ? '' : 's'}, ${t.end_date ? t.status : 'in progress'}, ${formatDateRange(t.start_date, t.end_date)}`
        )
      );
    return section(
      isTitle ? 'Title test' : 'Thumbnail test',
      flagged.length ? items : hint(isTitle ? 'No titles flagged yet.' : 'No concepts with an image flagged yet.'),
      existing.length ? el('p', {}, 'Already on the video:') : null,
      existing.length ? el('ul', { className: 'pb-list' }, ...existing) : null,
      reason ? hint(reason) : null,
      create
    );
  }

  Planner.registerTab('publish', async (panel) => {
    let state;
    try {
      // Not Planner.request: reload() renders from inside the save queue, so a
      // queued read here would wait on itself.
      state = await api(Planner.url('/link'));
    } catch (error) {
      panel.replaceChildren(el('div', { className: 'error-text' }, `Could not load this tab: ${error.message}`));
      return;
    }
    const plan = Planner.plan;
    const { video, videos, tests, days_from_target } = state;
    const status = el('p', { className: 'pb-hint' }, notice);
    status.setAttribute('role', 'status');
    notice = '';
    const error = el('div', { id: 'pb-error', className: 'error-text' });
    error.setAttribute('role', 'alert');
    panel.replaceChildren(
      status,
      error,
      video ? linkedCard(video, plan) : picker(videos),
      comparison(plan, video, days_from_target),
      promoter('title', plan, video, tests),
      promoter('thumbnail', plan, video, tests)
    );
  });
})();

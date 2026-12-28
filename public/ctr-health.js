// ---------- CTR Health (ctr-health.html) ----------

// Each level has its own symbol and wording, so colour is never the only cue.
const CTR_LEVELS = {
  well_below: { symbol: '▼▼', label: 'Well below average' },
  slightly_below: { symbol: '▼', label: 'Slightly below average' },
  at_or_above: { symbol: '✓', label: 'At or above average' },
};

const CTR_TIPS = {
  page:
    'Missed clicks = impressions × (channel average CTR − video CTR): the extra clicks a video would have had at your average. Start at the top: YouTube is showing these videos, but the title or thumbnail is not winning the click.',
  average:
    'All clicks divided by all impressions across the channel for these dates. The content and impression filters do not change it. Shorts are included, and they are mostly watched without a thumbnail click.',
  key:
    'Well below means under 80% of your average: try a new thumbnail or title. Slightly below can be normal, because CTR falls as YouTube shows a video to wider audiences.',
  duration:
    'Read this with CTR. Low CTR but viewers stay: the video is good and the packaging undersells it, so change the thumbnail or title. Both low: the topic may be the problem, not the packaging.',
};

const percent = (fraction) => `${(fraction * 100).toFixed(1)}%`;
const count = (value) => Math.round(value).toLocaleString();

function duration(seconds) {
  return `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function levelBadge(level) {
  const { symbol, label } = CTR_LEVELS[level];
  const badge = el('span', `badge ctr-badge ctr-${level}`);
  const glyph = el('span', '', symbol);
  glyph.setAttribute('aria-hidden', 'true');
  badge.append(glyph, ` ${label}`);
  return badge;
}

// Snapshot numbers, "no data" for anything YouTube did not report.
function snapshotLine(snapshot) {
  const line = el('div', 'ctr-meta');
  if (!snapshot) {
    line.textContent = 'No views or watch time synced yet';
    return line;
  }
  const show = (value, format) => (value === null ? 'no data' : format(value));
  const parts = [
    `Views ${show(snapshot.views, count)}`,
    `Avg view duration ${show(snapshot.avg_view_duration_seconds, duration)}`,
    `Watch hours ${show(snapshot.watch_time_hours, (v) => v.toFixed(1))}`,
    `Subscribers ${show(snapshot.subscriber_change, (v) => (v > 0 ? `+${v}` : String(v)))}`,
  ];
  line.append(
    el('span', '', `28 days to ${formatDate(snapshot.period_end)}:`),
    ...parts.map((part) => el('span', '', part))
  );
  return line;
}

function initCtrHealth() {
  const list = qs('ctr-list');
  const empty = qs('ctr-empty');
  const summary = qs('ctr-summary');
  const error = qs('ctr-error');
  const period = qs('ctr-period');
  const showDismissed = qs('ctr-show-dismissed');
  let data = null;
  let latestRequest = 0;

  qs('ctr-heading').appendChild(infoTip(CTR_TIPS.page));
  const key = qs('ctr-key');
  Object.keys(CTR_LEVELS).forEach((level) => key.appendChild(levelBadge(level)));
  key.appendChild(infoTip(CTR_TIPS.key));
  const durationTip = el('span', 'ctr-key-duration', 'CTR and view duration');
  durationTip.appendChild(infoTip(CTR_TIPS.duration));
  key.appendChild(durationTip);

  async function load() {
    const request = ++latestRequest;
    const params = new URLSearchParams({ type: qs('ctr-type').value });
    const min = qs('ctr-min').value.trim();
    if (min) params.set('min', min);
    if (period.value === 'custom') {
      if (qs('ctr-from').value) params.set('from', qs('ctr-from').value);
      if (qs('ctr-to').value) params.set('to', qs('ctr-to').value);
    } else {
      params.set('days', period.value);
    }
    try {
      const result = await api(`/api/ctr-health?${params}`);
      // A slower, older answer must not overwrite a newer one.
      if (request !== latestRequest) return;
      data = result;
      error.textContent = '';
    } catch (err) {
      if (request !== latestRequest) return;
      data = null;
      error.textContent = `Could not load CTR health: ${err.message}`;
    }
    render();
  }

  async function setDismissed(row, button) {
    button.disabled = true;
    try {
      await api(`/api/ctr-health/dismissed/${encodeURIComponent(row.video_id)}`, {
        method: row.dismissed ? 'DELETE' : 'PUT',
      });
      row.dismissed = !row.dismissed;
      error.textContent = '';
      render();
    } catch (err) {
      button.disabled = false;
      error.textContent = `Could not save: ${err.message}`;
    }
  }

  function buildRow(row, rank) {
    const item = el('li', `ctr-row ctr-${row.level}${row.dismissed ? ' ctr-dismissed' : ''}`);
    const href = `/content?id=${encodeURIComponent(row.video_id)}`;

    const thumbLink = el('a', 'ctr-thumb');
    thumbLink.href = href;
    thumbLink.tabIndex = -1;
    thumbLink.setAttribute('aria-hidden', 'true');
    const thumb = el('img');
    thumb.src = row.thumbnail_url || `https://img.youtube.com/vi/${encodeURIComponent(row.video_id)}/hqdefault.jpg`;
    thumb.alt = '';
    thumb.loading = 'lazy';
    thumbLink.appendChild(thumb);

    const main = el('div', 'ctr-main');
    const title = el('a', 'ctr-title', row.title);
    title.href = href;
    const badges = el('div', 'ctr-badges');
    badges.appendChild(levelBadge(row.level));
    if (row.video_type === 'short') badges.appendChild(el('span', 'badge short', 'Short'));
    if (row.dismissed) badges.appendChild(el('span', 'badge archived', 'Dismissed'));
    const numbers = el('div', 'ctr-meta');
    numbers.append(
      el('span', 'ctr-strong', `CTR ${percent(row.ctr)}`),
      el('span', '', `${count(row.impressions)} impressions`)
    );
    main.append(el('span', 'ctr-rank', `#${rank}`), title, badges, numbers, snapshotLine(row.snapshot));

    const side = el('div', 'ctr-side');
    const missed = Math.round(row.missed_clicks);
    side.append(
      el('div', 'ctr-missed', count(Math.abs(missed))),
      el('div', 'ctr-missed-label', missed >= 0 ? 'missed clicks' : 'clicks above average')
    );
    const button = el('button', 'secondary small', row.dismissed ? 'Restore' : 'Dismiss');
    button.type = 'button';
    button.setAttribute('aria-label', `${row.dismissed ? 'Restore' : 'Dismiss'} ${row.title}`);
    button.addEventListener('click', () => setDismissed(row, button));
    side.appendChild(button);

    item.append(thumbLink, main, side);
    return item;
  }

  function emptyMessage(hidden) {
    if (!data.latest_date) {
      return 'No impression data yet. It arrives with the YouTube analytics sync, after you connect your channel.';
    }
    if (data.channel_avg_ctr === null) return 'No impression data between these dates.';
    if (hidden > 0) return 'Every matching video is dismissed. Tick "Show dismissed" to see them.';
    return 'No videos match these filters. Try a lower minimum impressions.';
  }

  function renderSummary(hidden) {
    summary.textContent = '';
    if (data.channel_avg_ctr === null) return;
    const average = el('div', 'ctr-average', `Channel average CTR ${percent(data.channel_avg_ctr)}`);
    average.appendChild(infoTip(CTR_TIPS.average));
    const span = Math.round((Date.parse(data.to) - Date.parse(data.from)) / 86_400_000) + 1;
    const notes = [`${formatDateRange(data.from, data.to)}, data for ${data.data_days} of ${span} days`];
    const videos = (n) => `${n} ${n === 1 ? 'video' : 'videos'}`;
    if (data.below_threshold) {
      notes.push(`${videos(data.below_threshold)} under ${count(data.min_impressions)} impressions hidden`);
    }
    if (data.no_data) notes.push(`${videos(data.no_data)} with no impression data`);
    if (hidden) notes.push(`${videos(hidden)} dismissed and hidden`);
    summary.append(average, el('div', '', notes.join(' · ')));
  }

  function render() {
    list.textContent = '';
    if (!data) {
      summary.textContent = '';
      empty.style.display = 'none';
      return;
    }
    const rows = data.rows.filter((row) => showDismissed.checked || !row.dismissed);
    const hidden = data.rows.length - rows.length;
    rows.forEach((row, index) => list.appendChild(buildRow(row, index + 1)));
    renderSummary(hidden);
    empty.style.display = rows.length ? 'none' : '';
    if (!rows.length) empty.textContent = emptyMessage(hidden);
  }

  period.addEventListener('change', () => {
    const custom = period.value === 'custom';
    document.querySelectorAll('.ctr-custom').forEach((label) => (label.hidden = !custom));
    // Start the date boxes at whatever range is on screen.
    if (custom && data && data.from) {
      qs('ctr-from').value = data.from;
      qs('ctr-to').value = data.to;
    }
    load();
  });
  ['ctr-from', 'ctr-to', 'ctr-type', 'ctr-min'].forEach((id) => qs(id).addEventListener('change', load));
  showDismissed.addEventListener('change', () => {
    if (data) render();
  });

  load();
}

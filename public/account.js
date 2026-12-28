// ---------- Account and YouTube connection (account.html) ----------

const CONNECT_ERRORS = {
  cancelled: 'Connecting was cancelled.',
  state: 'The attempt expired. Please try again.',
  scopes: 'Both YouTube permissions are needed. Leave both boxes ticked and try again.',
  no_channel: 'That account has no YouTube channel. Pick the account or Brand Account that owns your channel.',
  wrong_channel:
    'That is not the channel this Ariadne is set up for. Try again and pick the right account or Brand Account.',
  google: 'Google did not complete the connection. Please try again.',
};

// A backfill is one step per 15 videos; this is only a runaway guard.
const MAX_SYNC_STEPS = 1000;

async function initAccount() {
  const connectButton = qs('connect-button');
  const syncButton = qs('analytics-sync');
  const disconnectButton = qs('disconnect-button');
  const progress = qs('sync-progress');
  const error = qs('account-error');
  const params = new URLSearchParams(window.location.search);

  const code = params.get('error');
  if (code) error.textContent = CONNECT_ERRORS[code] || CONNECT_ERRORS.google;
  // So a reload doesn't repeat the message or start another sync.
  if (window.location.search) history.replaceState(null, '', '/account');

  const count = (value) => (value === null || value === undefined ? '–' : Math.round(value).toLocaleString());
  const percent = (value) => (value === null || value === undefined ? '–' : `${(value * 100).toFixed(1)}%`);
  const duration = (value) =>
    value === null || value === undefined ? '–' : `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
  const when = (value) => (value ? new Date(value).toLocaleString() : 'never');

  async function load() {
    const [account, rows] = await Promise.all([api('/api/account'), api('/api/account/analytics')]);
    const { connection, channel } = account;
    qs('account-email').textContent = `Signed in as ${account.email}`;

    let status = 'Not connected. Connect your channel to pull impressions, click-through rate and watch time.';
    if (connection) {
      status = `Connected to ${connection.channel_title}. Last synced: ${when(connection.last_synced_at)}.`;
      if (connection.status === 'reconnect') status = 'YouTube access has expired or was removed. Connect again.';
    }
    qs('connection-status').textContent = status;
    if (connection?.last_error && !error.textContent) error.textContent = connection.last_error;

    const usable = connection?.status === 'active';
    connectButton.hidden = usable;
    connectButton.textContent = connection ? 'Reconnect YouTube' : 'Connect YouTube';
    syncButton.hidden = !usable;
    disconnectButton.hidden = !connection;

    qs('channel-section').hidden = !channel;
    if (channel) {
      const ctr =
        channel.avg_ctr === null
          ? 'CTR not available yet (YouTube takes about 48 hours to produce the first impression report)'
          : `CTR ${percent(channel.avg_ctr)} from ${count(channel.impressions)} impressions over ${channel.reach_days} day(s)`;
      qs('channel-summary').textContent =
        `${channel.period_start} to ${channel.period_end}: ${ctr}. ${count(channel.views)} views, ` +
        `${count(channel.watch_time_hours)} watch hours.`;
    }

    const body = qs('analytics-body');
    body.textContent = '';
    for (const row of rows) {
      const tr = document.createElement('tr');
      tr.className = 'content-row';
      tr.addEventListener('click', () => {
        window.location.href = `/content?id=${encodeURIComponent(row.video_id)}`;
      });
      for (const text of [
        row.title,
        count(row.impressions),
        percent(row.ctr),
        count(row.views),
        row.watch_time_hours === null ? '–' : row.watch_time_hours.toFixed(1),
        duration(row.avg_view_duration_seconds),
        count(row.subscriber_change),
        when(row.snapshotted_at),
      ]) {
        const td = document.createElement('td');
        td.textContent = text;
        tr.appendChild(td);
      }
      body.appendChild(tr);
    }
    qs('analytics-wrap').hidden = rows.length === 0;
    return connection;
  }

  async function sync() {
    syncButton.disabled = true;
    disconnectButton.disabled = true;
    error.textContent = '';
    let imported = 0;
    try {
      progress.textContent = 'Syncing… keep this page open.';
      for (let i = 0; i < MAX_SYNC_STEPS; i++) {
        const result = await api('/api/account/sync', { method: 'POST' });
        if (result.done) {
          progress.textContent = `Sync finished.${imported ? ` ${imported} video(s) imported.` : ''}`;
          if (result.warning) error.textContent = result.warning;
          break;
        }
        imported += result.imported || 0;
        progress.textContent =
          result.stage === 'videos'
            ? `Importing your video history… ${imported} new video(s) so far. Keep this page open.`
            : 'Reading impression reports…';
      }
    } catch (err) {
      progress.textContent = '';
      error.textContent = `Sync failed: ${err.message}`;
    } finally {
      syncButton.disabled = false;
      disconnectButton.disabled = false;
      const message = error.textContent;
      await load();
      error.textContent = message || error.textContent;
    }
  }

  syncButton.addEventListener('click', sync);
  initSyncButton((result, err) => {
    progress.textContent = err ? `Sync failed: ${err.message}` : 'Video list synced.';
  });

  disconnectButton.addEventListener('click', async () => {
    const ok = await confirmModal(
      'Disconnect YouTube? This removes Ariadne’s access and deletes the analytics it has collected. ' +
        'Your videos, notes, tests and plans stay.'
    );
    if (!ok) return;
    try {
      const result = await api('/api/account/connection', { method: 'DELETE' });
      error.textContent = result.revoked
        ? ''
        : 'Disconnected here, but Google could not be told. Remove access at myaccount.google.com/permissions.';
      progress.textContent = 'Disconnected.';
      await load();
    } catch (err) {
      error.textContent = `Could not disconnect: ${err.message}`;
    }
  });

  qs('sign-out').addEventListener('click', async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
      window.location.href = '/login';
    } catch (err) {
      error.textContent = `Could not sign out: ${err.message}`;
    }
  });

  try {
    const connection = await load();
    if (connection?.status === 'active' && (params.has('connected') || !connection.backfill_done)) await sync();
  } catch (err) {
    qs('connection-status').textContent = '';
    error.textContent = `Could not load your account: ${err.message}`;
  }
}

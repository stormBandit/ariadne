#!/usr/bin/env node
// Spike IG0 probe. Throwaway, not product code. See docs/spikes/ig0-instagram.md.
//
// GET requests only. Writes nothing to disk. The token is read from IG_ACCESS_TOKEN
// and is redacted from everything printed.
//
//   IG_ACCESS_TOKEN  required
//   IG_ROUTE         facebook (default) | unified | instagram
//   IG_API_VERSION   default v27.0
//   IG_USER_ID       optional, pick the account if the token covers more than one
//   IG_REEL_ID, IG_FEED_ID, IG_STORY_ID   optional, probe a specific media object

import { pathToFileURL } from 'node:url';

const HOSTS = {
  facebook: 'graph.facebook.com',
  unified: 'graph.facebook.com',
  instagram: 'graph.instagram.com',
};

// [label, metric, extra query params]
const single = (names) => names.map((name) => [name, name, {}]);

export const STORY_METRICS = [
  ...single([
    'views', 'reach', 'shares', 'replies', 'follows', 'profile_visits', 'profile_activity',
    'total_interactions', 'navigation',
  ]),
  ['navigation by action', 'navigation', { breakdown: 'story_navigation_action_type' }],
  ['profile_activity by action', 'profile_activity', { breakdown: 'action_type' }],
  // Documented as unavailable with Instagram Login.
  ...single(['link_clicks', 'reposts', 'viewers']),
  ...single(['facebook_views']),
];

export const REEL_METRICS = single([
  'views', 'reach', 'likes', 'comments', 'shares', 'saved', 'total_interactions',
  'ig_reels_avg_watch_time', 'ig_reels_video_view_total_time', 'reels_skip_rate',
  'facebook_views', 'crossposted_views', 'reposts', 'viewers', 'total_views',
]);

export const FEED_METRICS = single([
  'views', 'reach', 'likes', 'comments', 'shares', 'saved', 'total_interactions', 'follows',
  'profile_visits', 'profile_activity', 'reposts', 'viewers',
]);

const DAY_TOTAL = { period: 'day', metric_type: 'total_value' };

export const ACCOUNT_METRICS = [
  ...[
    'views', 'reach', 'accounts_engaged', 'total_interactions', 'likes', 'comments', 'shares',
    'saves', 'replies', 'reposts', 'profile_views', 'profile_links_taps', 'website_clicks',
    'follows_and_unfollows', 'viewers', 'active_follower_count',
  ].map((name) => [name, name, DAY_TOTAL]),
  ['reach by follow_type', 'reach', { ...DAY_TOTAL, breakdown: 'follow_type' }],
  ['views by media_product_type', 'views', { ...DAY_TOTAL, breakdown: 'media_product_type' }],
  ['follower_count', 'follower_count', { period: 'day' }],
  ['online_followers', 'online_followers', { period: 'lifetime' }],
  ...['follower_demographics', 'reached_audience_demographics', 'engaged_audience_demographics'].map(
    (name) => [
      name,
      name,
      { period: 'lifetime', timeframe: 'this_month', metric_type: 'total_value', breakdown: 'country' },
    ],
  ),
];

export function redact(text, token) {
  let out = String(text);
  if (token) {
    for (const form of new Set([token, encodeURIComponent(token)])) {
      out = out.split(form).join('[REDACTED]');
    }
  }
  return out
    .replace(/(access_token|client_secret|fb_exchange_token)(=|%3D|"\s*:\s*")[^&\s"']+/gi, '$1$2[REDACTED]')
    .replace(/\b(EAA|IG)[A-Za-z0-9_-]{30,}/g, '[REDACTED]');
}

const mask = (id) => (id ? `...${String(id).slice(-4)}` : '?');

function makeClient({ token, host, version, fetchImpl }) {
  return async function get(path, params = {}) {
    const url = new URL(`https://${host}/${version}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    url.searchParams.set('access_token', token);

    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
      });
    } catch (err) {
      const cause = err?.cause?.code ?? err?.cause?.message;
      return { ok: false, error: { message: `request failed: ${err?.message}${cause ? ` (${cause})` : ''}` } };
    }

    let body;
    try {
      body = await response.json();
    } catch {
      return { ok: false, error: { message: `HTTP ${response.status}, response was not JSON` } };
    }

    if (!response.ok || body?.error || body?.error_message) {
      const error = body?.error ?? {};
      return {
        ok: false,
        error: {
          code: error.code ?? body?.code,
          subcode: error.error_subcode,
          message: error.message ?? body?.error_message ?? `HTTP ${response.status}`,
        },
      };
    }
    return { ok: true, body };
  };
}

function describeError({ code, subcode, message }) {
  const codes = [code, subcode].filter((c) => c !== undefined).join('/');
  return `${codes ? `#${codes} ` : ''}${message}`
    .replace(/\s+/g, ' ')
    .replace(/\d{12,}/g, mask) // account and media ids
    .slice(0, 160);
}

function summarise(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'object') return `{${Object.keys(value).length} keys}`;
  return String(value);
}

// Returns { status, detail } for one insights response. A missing value is never shown as 0.
export function readInsight(result) {
  if (!result.ok) {
    const notEnough = result.error.code === 10 && /not enough viewers/i.test(result.error.message);
    return { status: notEnough ? 'TOO-FEW' : 'ERROR', detail: describeError(result.error) };
  }
  const item = result.body?.data?.[0];
  if (!item) return { status: 'EMPTY', detail: 'no data returned' };

  const breakdowns = item.total_value?.breakdowns;
  if (breakdowns) {
    const results = breakdowns.flatMap((b) => b.results ?? []);
    if (!results.length) {
      const total = summarise(item.total_value.value);
      return { status: 'EMPTY', detail: `no breakdown rows${total ? ` (total ${total})` : ''}` };
    }
    // Demographic metrics: report the bucket count only.
    if (/demographics/.test(item.name)) return { status: 'OK', detail: `${results.length} buckets` };
    return {
      status: 'OK',
      detail: results.map((r) => `${(r.dimension_values ?? []).join('+')}=${summarise(r.value)}`).join(', '),
    };
  }

  const total = summarise(item.total_value?.value);
  if (total !== undefined) return { status: 'OK', detail: total };

  const series = (item.values ?? []).map((v) => summarise(v.value)).filter((v) => v !== undefined);
  if (!series.length) return { status: 'EMPTY', detail: 'metric returned with no value' };
  return { status: 'OK', detail: series.slice(-7).join(', ') };
}

async function findAccount(get, route, wantedId) {
  if (route === 'instagram') {
    const result = await get('/me', { fields: 'user_id,username,account_type,followers_count,media_count' });
    if (!result.ok) return { error: result.error };
    const me = result.body?.data?.[0] ?? result.body;
    return { id: wantedId ?? me.user_id, info: me, count: 1 };
  }

  let accounts;
  if (route === 'unified') {
    const result = await get('/me/assigned_instagram_accounts', { fields: 'id,username' });
    if (!result.ok) return { error: result.error };
    accounts = result.body?.data ?? [];
  } else {
    const result = await get('/me/accounts', { fields: 'instagram_business_account{id}' });
    if (!result.ok) return { error: result.error };
    accounts = (result.body?.data ?? []).map((page) => page.instagram_business_account).filter(Boolean);
  }

  const id = wantedId ?? accounts[0]?.id;
  if (!id) {
    return {
      error: {
        message:
          route === 'unified'
            ? 'token has no assigned Instagram accounts'
            : 'no Page with a linked Instagram professional account is visible to this token',
      },
    };
  }
  const details = await get(`/${id}`, { fields: 'followers_count,media_count' });
  return { id, info: details.ok ? details.body : {}, count: accounts.length, detailError: details.error };
}

export async function run({ env = process.env, fetchImpl = fetch, out = console.log } = {}) {
  const token = (env.IG_ACCESS_TOKEN ?? '').trim();
  const print = (line = '') => out(redact(line, token));
  const route = env.IG_ROUTE || 'facebook';
  const version = env.IG_API_VERSION || 'v27.0';

  if (!token || /\s/.test(token)) {
    print('Set IG_ACCESS_TOKEN to a single token value. See docs/spikes/ig0-instagram.md.');
    return 2;
  }
  if (!Object.hasOwn(HOSTS, route)) {
    print('IG_ROUTE must be one of: facebook, unified, instagram');
    return 2;
  }
  if (!/^v\d+\.\d+$/.test(version)) {
    print('IG_API_VERSION must look like v27.0');
    return 2;
  }
  for (const name of ['IG_USER_ID', 'IG_REEL_ID', 'IG_FEED_ID', 'IG_STORY_ID']) {
    if (env[name] && !/^\d+$/.test(env[name])) {
      print(`${name} must be digits only`);
      return 2;
    }
  }

  const host = HOSTS[route];
  const get = makeClient({ token, host, version, fetchImpl });
  const row = (check, item, status, detail) =>
    print(`${check.padEnd(8)} ${item.padEnd(32)} ${status.padEnd(8)} ${detail}`);

  print(`IG0 probe  route=${route}  host=${host}  version=${version}  run=${new Date().toISOString()}`);
  print('Output contains real account numbers. Do not commit it or paste it into the public repo.');
  print();
  row('CHECK', 'ITEM', 'RESULT', 'DETAIL');

  const account = await findAccount(get, route, env.IG_USER_ID);
  if (account.error) {
    row('account', 'read account', 'ERROR', describeError(account.error));
    return 1;
  }
  const { id, info } = account;
  row(
    'account',
    'read account',
    'OK',
    `id ${mask(id)}, type ${info.account_type ?? 'n/a'}, followers ${info.followers_count ?? 'n/a'}, ` +
      `media ${info.media_count ?? 'n/a'}, accounts on token ${account.count}`,
  );
  if (account.detailError) row('account', 'account fields', 'ERROR', describeError(account.detailError));

  const probeMedia = async (check, mediaId, metrics) => {
    for (const [label, metric, params] of metrics) {
      const { status, detail } = readInsight(await get(`/${mediaId}/insights`, { metric, ...params }));
      row(check, label, status, detail);
    }
  };

  // Stories
  const fields = 'id,media_type,media_product_type,timestamp';
  const fetchList = async (check, path, params) => {
    let result = await get(path, params);
    // media_product_type is documented for Facebook Login only, so retry without it.
    if (!result.ok && /media_product_type/.test(result.error.message)) {
      row(check, 'field media_product_type', 'ERROR', describeError(result.error));
      result = await get(path, { ...params, fields: fields.replace(',media_product_type', '') });
    }
    if (!result.ok) {
      row(check, `list ${check}`, 'ERROR', describeError(result.error));
      return [];
    }
    const items = result.body?.data ?? [];
    row(check, `list ${check}`, items.length ? 'OK' : 'EMPTY', `${items.length} item(s)`);
    return items;
  };
  const byTime = (a, b) => String(a.timestamp).localeCompare(String(b.timestamp));
  const stories = await fetchList('stories', `/${id}/stories`, { fields });
  // Oldest live story first choice: it has had the most time to collect viewers.
  const story = env.IG_STORY_ID ? { id: env.IG_STORY_ID } : [...stories].sort(byTime)[0];
  if (story) {
    row('story', 'probing', 'INFO', `id ${mask(story.id)}, posted ${story.timestamp ?? 'n/a'}`);
    await probeMedia('story', story.id, STORY_METRICS);
  } else {
    row('story', 'insights', 'SKIPPED', 'no live story; post one and rerun');
  }

  // Reel and feed post
  const media = await fetchList('media', `/${id}/media`, { fields, limit: '50' });
  const newestFirst = [...media].sort(byTime).reverse();
  // Metrics can lag up to 48h, so prefer something older than that.
  const cutoff = Date.now() - 48 * 3600 * 1000;
  const pick = (matches) => {
    const found = newestFirst.filter(matches);
    return found.find((m) => Date.parse(m.timestamp) < cutoff) ?? found[0];
  };
  const reel = env.IG_REEL_ID
    ? { id: env.IG_REEL_ID }
    : pick((m) => (m.media_product_type ? m.media_product_type === 'REELS' : m.media_type === 'VIDEO'));
  const feed = env.IG_FEED_ID
    ? { id: env.IG_FEED_ID }
    : pick((m) =>
        m.media_product_type ? m.media_product_type === 'FEED' : m.media_type !== 'VIDEO',
      );

  for (const [check, item, metrics] of [['reel', reel, REEL_METRICS], ['feed', feed, FEED_METRICS]]) {
    if (!item) {
      row(check, 'insights', 'SKIPPED', `no ${check} found in the last 50 media`);
      continue;
    }
    const type = item.media_product_type ?? `not returned (media_type ${item.media_type ?? 'n/a'})`;
    row(check, 'probing', 'INFO', `id ${mask(item.id)}, posted ${item.timestamp ?? 'n/a'}, product type ${type}`);
    await probeMedia(check, item.id, metrics);
  }

  // Account insights (the API looks back 24h when no range is given)
  await probeMedia('insights', id, ACCOUNT_METRICS);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(redact(`probe failed: ${err?.stack ?? err}`, (process.env.IG_ACCESS_TOKEN ?? '').trim()));
      process.exitCode = 1;
    },
  );
}

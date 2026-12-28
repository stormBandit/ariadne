import { env, fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { open, seal, sha256 } from './crypto';
import { app } from './index';
import { authEnv, begin, Browser, connect, idToken, mockCerts, mockToken, ORIGIN, OWNER, signIn } from './test-google';
import { applySchema } from './test-schema';

beforeAll(async () => {
  await applySchema(env.DB);
  fetchMock.activate();
  fetchMock.disableNetConnect();
});

beforeEach(async () => {
  for (const table of ['sessions', 'users', 'youtube_connections', 'youtube_videos']) {
    await env.DB.exec(`DELETE FROM ${table}`);
  }
});

afterEach(() => fetchMock.assertNoPendingInterceptors());

const count = async (table: string) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
const setCookies = (res: Response) => (res.headers as unknown as { getSetCookie(): string[] }).getSetCookie();
const errorOf = (res: Response) => new URL(res.headers.get('Location')!, ORIGIN).searchParams.get('error');

describe('sign-in switched off', () => {
  it('needs no login and has no account endpoints', async () => {
    const call = (path: string) => app.request(path, {}, env);
    expect((await call('/api/content')).status).toBe(200);
    expect(await (await call('/auth/status')).json()).toEqual({ enabled: false });
    expect((await call('/auth/login')).status).toBe(404);
    expect((await call('/api/account')).status).toBe(404);
  });
});

describe('half-configured sign-in', () => {
  it.each([
    ['GOOGLE_CLIENT_ID'],
    ['GOOGLE_CLIENT_SECRET'],
    ['OWNER_EMAIL'],
    ['TOKEN_ENC_KEY'],
  ])('locks the app when %s is missing', async (name) => {
    const browser = new Browser(authEnv({ [name]: '' }));
    expect((await browser.get('/api/content')).status).toBe(503);
    expect((await browser.get('/auth/login')).status).toBe(503);
    expect((await browser.get('/')).headers.get('Location')).toBe('/login');
    const status = (await (await browser.get('/auth/status')).json()) as { problems: string[] };
    expect(status.problems.join()).toContain(name);
  });

  it('rejects a key of the wrong size', async () => {
    for (const key of [btoa('short'), '%%%not-base64']) {
      expect((await new Browser(authEnv({ TOKEN_ENC_KEY: key })).get('/api/content')).status).toBe(503);
    }
  });
});

describe('signed out', () => {
  it('401s the API, including a forged session cookie', async () => {
    const browser = new Browser();
    for (const path of ['/api/content', '/api/plans', '/api/account']) {
      expect((await browser.get(path)).status, path).toBe(401);
    }
    browser.cookies.set('ariadne_session', 'forged');
    expect((await browser.get('/api/content')).status).toBe(401);
  });

  it('sends pages to the login page but serves it and the scripts', async () => {
    const browser = new Browser();
    for (const path of ['/', '/content?id=x', '/plans', '/account', '/index.html']) {
      const res = await browser.get(path);
      expect([res.status, res.headers.get('Location')], path).toEqual([302, '/login']);
    }
    const login = await browser.get('/login');
    expect(login.status).toBe(200);
    expect(login.headers.get('X-Frame-Options')).toBe('DENY');
    expect((await browser.get('/styles.css')).status).toBe(200);
    expect(await (await browser.get('/auth/status')).json()).toEqual({ enabled: true, signedIn: false });
    expect((await browser.get('/auth/connect')).headers.get('Location')).toBe('/login');
  });
});

describe('sign in with Google', () => {
  it('uses state, nonce and PKCE, and asks only for identity', async () => {
    const browser = new Browser();
    const url = await begin(browser, '/auth/login');
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toBe('openid email');
    expect(url.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/auth/callback`);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('access_type')).toBeNull();

    let verifier = '';
    mockToken(
      { access_token: 'at', id_token: await idToken({ sub: 's', email: OWNER, nonce: url.searchParams.get('nonce') }) },
      { check: (sent) => (verifier = sent.get('code_verifier')!) }
    );
    await mockCerts();
    const res = await browser.get(`/auth/callback?code=c&state=${url.searchParams.get('state')}`);
    expect(res.headers.get('Location')).toBe('/');
    expect(await sha256(verifier)).toBe(url.searchParams.get('code_challenge'));

    const cookie = setCookies(res).find((c) => c.startsWith('ariadne_session='))!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    // Only the hash of the session id is stored.
    const token = browser.cookies.get('ariadne_session')!;
    const row = await env.DB.prepare('SELECT id_hash FROM sessions').first<{ id_hash: string }>();
    expect(row!.id_hash).toBe(await sha256(token));
    expect(row!.id_hash).not.toBe(token);
    expect(browser.cookies.has('ariadne_oauth')).toBe(false);
  });

  it('marks cookies Secure and __Host- over https', async () => {
    const res = await app.request('https://ariadne.example/auth/login', {}, authEnv());
    const cookie = setCookies(res)[0];
    expect(cookie).toMatch(/Secure/);
    expect((await app.request('https://ariadne.example/api/content', {}, authEnv())).status).toBe(401);
  });

  it('gives the owner the existing data', async () => {
    await env.DB.prepare(`INSERT INTO youtube_videos (user_id, video_id, title) VALUES ('dalton', 'v1', 'Old')`).run();
    const browser = new Browser();
    await signIn(browser, 'Owner@Example.com');
    const list = (await (await browser.get('/api/content')).json()) as unknown[];
    expect(list).toHaveLength(1);
  });

  it('is closed to other accounts unless allowlisted, and gives them an empty user', async () => {
    await env.DB.prepare(`INSERT INTO youtube_videos (user_id, video_id, title) VALUES ('dalton', 'v1', 'Old')`).run();
    const stranger = new Browser();
    expect(errorOf(await signIn(stranger, 'other@example.com'))).toBe('not_allowed');
    expect(await count('users')).toBe(0);
    expect(await count('sessions')).toBe(0);

    const invited = new Browser(authEnv({ ALLOWED_EMAILS: ' x@example.com , other@example.com ' }));
    await signIn(invited, 'other@example.com');
    expect(await (await invited.get('/api/content')).json()).toEqual([]);
    expect((await invited.get('/api/content/v1')).status).toBe(404);
    expect((await invited.request('POST', '/api/sync/youtube')).status).toBe(409);
    const user = await env.DB.prepare('SELECT user_id FROM users').first<{ user_id: string }>();
    expect(user!.user_id).toMatch(/^u_/);

    // Taking them off the list ends the session at once.
    invited.env = authEnv();
    expect((await invited.get('/api/content')).status).toBe(401);
  });

  it('recognises a returning account and keeps the owner data bound to one Google id', async () => {
    const browser = new Browser();
    await signIn(browser, OWNER, 'sub-1');
    await signIn(browser, OWNER, 'sub-1');
    expect(await count('users')).toBe(1);
    expect(await count('sessions')).toBe(1); // the old session was replaced
    expect(errorOf(await signIn(new Browser(), OWNER, 'sub-2'))).toBe('not_allowed');
    // Same Google account, address no longer allowed.
    expect(errorOf(await signIn(new Browser(), 'changed@example.com', 'sub-1'))).toBe('not_allowed');
  });

  it('rejects a missing, wrong or expired state', async () => {
    const browser = new Browser();
    expect(errorOf(await browser.get('/auth/callback?code=c&state=x'))).toBe('state');
    await begin(browser, '/auth/login');
    expect(errorOf(await browser.get('/auth/callback?code=c&state=wrong'))).toBe('state');

    const key = authEnv().TOKEN_ENC_KEY;
    const expired = { state: 's', verifier: 'v', nonce: 'n', purpose: 'login', expires: Date.now() - 1 };
    browser.cookies.set('ariadne_oauth', await seal(key, JSON.stringify(expired), 'oauth-flow'));
    expect(errorOf(await browser.get('/auth/callback?code=c&state=s'))).toBe('state');
    browser.cookies.set('ariadne_oauth', 'v1.junk.junk');
    expect(errorOf(await browser.get('/auth/callback?code=c&state=s'))).toBe('state');
    expect(await count('sessions')).toBe(0);
  });

  it('handles the user cancelling and Google failing', async () => {
    const browser = new Browser();
    let url = await begin(browser, '/auth/login');
    expect(errorOf(await browser.get(`/auth/callback?error=access_denied&state=${url.searchParams.get('state')}`))).toBe(
      'cancelled'
    );
    url = await begin(browser, '/auth/login');
    mockToken({ error: 'invalid_grant' }, { status: 400 });
    expect(errorOf(await browser.get(`/auth/callback?code=c&state=${url.searchParams.get('state')}`))).toBe('google');
    url = await begin(browser, '/auth/login');
    mockToken({ access_token: 'at' });
    expect(errorOf(await browser.get(`/auth/callback?code=c&state=${url.searchParams.get('state')}`))).toBe('google');
  });

  const past = Math.floor(Date.now() / 1000) - 3600;
  it.each<[string, Record<string, unknown>, Record<string, unknown>?, boolean?]>([
    ['another audience', { aud: 'someone-else' }],
    ['another authorized party', { azp: 'someone-else' }],
    ['another issuer', { iss: 'https://evil.example' }],
    ['an expired token', { exp: past }],
    ['a token from the future', { iat: Math.floor(Date.now() / 1000) + 3600 }],
    ['the wrong nonce', { nonce: 'replayed' }],
    ['an unverified address', { email_verified: false }],
    ['no subject', { sub: '' }],
    ['no signature algorithm', {}, { alg: 'none' }],
    ['an unknown signing key', {}, { kid: 'nope' }],
    ['a tampered payload', {}, {}, true],
  ])('rejects an ID token with %s', async (_name, claims, header = {}, tamper = false) => {
    const browser = new Browser();
    const url = await begin(browser, '/auth/login');
    let token = await idToken({ sub: 's', email: OWNER, nonce: url.searchParams.get('nonce'), ...claims }, header);
    if (tamper) {
      const [head, , signature] = token.split('.');
      const forged = await idToken({ sub: 'x', email: OWNER, nonce: url.searchParams.get('nonce') });
      token = `${head}.${forged.split('.')[1]}.${signature}`;
    }
    mockToken({ access_token: 'at', id_token: token });
    if (header.alg !== 'none') await mockCerts();
    const res = await browser.get(`/auth/callback?code=c&state=${url.searchParams.get('state')}`);
    expect(errorOf(res)).toBe('google');
    expect(await count('users')).toBe(0);
  });

  it('rejects a token that is not a JWT', async () => {
    for (const token of ['nope', 'a.b.c']) {
      const browser = new Browser();
      const url = await begin(browser, '/auth/login');
      mockToken({ access_token: 'at', id_token: token });
      expect(errorOf(await browser.get(`/auth/callback?code=c&state=${url.searchParams.get('state')}`))).toBe('google');
    }
  });
});

describe('sessions', () => {
  it('ends on logout', async () => {
    const browser = new Browser();
    await signIn(browser);
    const token = browser.cookies.get('ariadne_session')!;
    expect((await browser.post('/auth/logout')).status).toBe(204);
    expect(await count('sessions')).toBe(0);
    browser.cookies.set('ariadne_session', token);
    expect((await browser.get('/api/content')).status).toBe(401);
    expect((await browser.post('/auth/logout')).status).toBe(204);
  });

  it('expires', async () => {
    const browser = new Browser();
    await signIn(browser);
    await env.DB.exec(`UPDATE sessions SET expires_at = '2000-01-01T00:00:00Z'`);
    expect((await browser.get('/api/content')).status).toBe(401);
  });

  it('refuses writes that do not come from this site', async () => {
    const browser = new Browser();
    await signIn(browser);
    for (const origin of ['https://evil.example', 'http://localhost:9999', null]) {
      for (const [method, path] of [
        ['POST', '/api/sync/youtube'],
        ['DELETE', '/api/content/v1'],
        ['PUT', '/api/links/1'],
        ['DELETE', '/api/account/connection'],
        ['POST', '/auth/logout'],
      ]) {
        expect((await browser.request(method, path, { origin })).status, `${method} ${path} ${origin}`).toBe(403);
      }
    }
    expect(await count('sessions')).toBe(1);
  });
});

describe('connect YouTube', () => {
  it('asks for read-only offline access and stores the refresh token encrypted', async () => {
    const browser = new Browser();
    await signIn(browser);
    const url = await begin(browser, '/auth/connect');
    expect(url.searchParams.get('scope')!.split(' ').every((s) => s.endsWith('.readonly'))).toBe(true);
    expect(url.searchParams.get('access_type')).toBe('offline');

    const res = await connect(browser);
    expect(res.headers.get('Location')).toBe('/account?connected=1');
    const row = await env.DB.prepare('SELECT * FROM youtube_connections').first<{ refresh_token: string }>();
    expect(row!.refresh_token).not.toContain('rt-secret');
    const key = authEnv().TOKEN_ENC_KEY;
    expect(await open(key, row!.refresh_token, 'refresh-token:dalton')).toBe('rt-secret');
    expect(await open(key, row!.refresh_token, 'refresh-token:someone-else')).toBeNull();

    const body = await (await browser.get('/api/account')).text();
    expect(body).toContain('Sample Channel');
    expect(body).not.toContain('rt-secret');
    expect(body).not.toContain(row!.refresh_token);

    // The dashboard waits for the backfill, unless told not to.
    expect((await browser.get('/')).headers.get('Location')).toBe('/account');
    expect((await browser.get('/?skip=1')).status).toBe(200);
  });

  it.each<[string, Record<string, unknown>, string | null, string]>([
    ['a scope was unticked', { scope: 'https://www.googleapis.com/auth/youtube.readonly' }, 'UUowner', 'scopes'],
    ['there is no refresh token', { refresh_token: '' }, 'UUowner', 'google'],
    ['the account has no channel', {}, null, 'no_channel'],
    ['the owner picks a different channel', {}, 'UUsomethingElse', 'wrong_channel'],
  ])('stores nothing when %s', async (_name, tokens, uploads, error) => {
    const browser = new Browser();
    await signIn(browser);
    expect(errorOf(await connect(browser, tokens, uploads))).toBe(error);
    expect(await count('youtube_connections')).toBe(0);
  });

  it('refuses a callback from a different session than the one that started it', async () => {
    const victim = new Browser();
    await signIn(victim);
    const url = await begin(victim, '/auth/connect');
    await env.DB.exec('DELETE FROM sessions');
    await signIn(victim);
    const res = await victim.get(`/auth/callback?code=c&state=${url.searchParams.get('state')}`);
    expect(errorOf(res)).toBe('state');
    expect(await count('youtube_connections')).toBe(0);
  });

  it('keeps progress when the same channel reconnects and resets it for another', async () => {
    const browser = new Browser(authEnv({ YOUTUBE_UPLOADS_PLAYLIST_ID: '' }));
    await signIn(browser);
    await connect(browser);
    await env.DB.exec(`UPDATE youtube_connections SET backfill_done = 1, reach_job_id = 'job', status = 'reconnect'`);
    const row = () => env.DB.prepare('SELECT backfill_done, reach_job_id, status FROM youtube_connections').first();
    await connect(browser);
    expect(await row()).toEqual({ backfill_done: 1, reach_job_id: 'job', status: 'active' });
    await connect(browser, {}, 'UUnew');
    expect(await row()).toEqual({ backfill_done: 0, reach_job_id: null, status: 'active' });
  });
});

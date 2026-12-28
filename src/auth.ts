// Google sign-in and the YouTube connection. Two separate consents: signing in
// asks only who you are; connecting YouTube asks for read-only access and lets
// the account picker choose a channel (which may be a Brand Account).

import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { open, randomToken, seal, sha256 } from './crypto';
import { AUTH_URL, Google, GoogleError, LOGIN_SCOPES, YOUTUBE_SCOPES } from './google';
import {
  DEFAULT_USER_ID,
  authEnabled,
  authProblems,
  readSession,
  sessionCookieName,
  userForGoogleAccount,
  type TenantEnv,
} from './tenant';

const SESSION_SECONDS = 30 * 24 * 60 * 60;
const FLOW_SECONDS = 10 * 60;
const FLOW_COOKIE = 'ariadne_oauth';
const FLOW_CONTEXT = 'oauth-flow';

export const tokenContext = (userId: string) => `refresh-token:${userId}`;

interface Flow {
  state: string;
  verifier: string;
  nonce: string;
  purpose: 'login' | 'connect';
  session?: string; // hash of the session that asked to connect
  expires: number;
}

type Env = { Bindings: TenantEnv };

// Writes must come from our own pages. Browsers always send Origin on POST,
// PUT, PATCH and DELETE; SameSite=Lax on the session cookie backs this up.
export function isCrossSiteWrite(request: Request): boolean {
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') return false;
  return request.headers.get('Origin') !== new URL(request.url).origin;
}

const redirectUri = (request: Request) => new URL('/auth/callback', request.url).toString();

const cookieOptions = (request: Request) => ({
  httpOnly: true,
  sameSite: 'Lax' as const,
  path: '/',
  secure: new URL(request.url).protocol === 'https:',
});

export const auth = new Hono<Env>();

auth.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  await next();
});

auth.get('/status', async (c) => {
  if (!authEnabled(c.env)) return c.json({ enabled: false });
  const problems = authProblems(c.env);
  // Variable names only; no values.
  if (problems.length > 0) return c.json({ enabled: true, signedIn: false, problems });
  const session = await readSession(c.env, c.req.raw);
  return c.json({ enabled: true, signedIn: session !== null, email: session?.email });
});

auth.use('*', async (c, next) => {
  if (!authEnabled(c.env)) return c.json({ error: 'sign-in is not enabled' }, 404);
  if (authProblems(c.env).length > 0) return c.json({ error: 'sign-in is not fully configured' }, 503);
  await next();
});

async function startFlow(c: Context<Env>, purpose: Flow['purpose'], session?: string) {
  const flow: Flow = {
    state: randomToken(),
    verifier: randomToken(),
    nonce: randomToken(),
    purpose,
    session,
    expires: Date.now() + FLOW_SECONDS * 1000,
  };
  // Kept in an encrypted cookie, so it is tied to this browser and starting a
  // sign-in costs no database writes.
  setCookie(c, FLOW_COOKIE, await seal(c.env.TOKEN_ENC_KEY!, JSON.stringify(flow), FLOW_CONTEXT), {
    ...cookieOptions(c.req.raw),
    maxAge: FLOW_SECONDS,
  });

  const url = new URL(AUTH_URL);
  const params: Record<string, string> = {
    client_id: c.env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri(c.req.raw),
    response_type: 'code',
    state: flow.state,
    code_challenge: await sha256(flow.verifier),
    code_challenge_method: 'S256',
  };
  if (purpose === 'login') {
    Object.assign(params, { scope: LOGIN_SCOPES.join(' '), nonce: flow.nonce, prompt: 'select_account' });
  } else {
    Object.assign(params, {
      scope: YOUTUBE_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent select_account',
    });
  }
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return c.redirect(url.toString(), 302);
}

auth.get('/login', (c) => startFlow(c, 'login'));

auth.get('/connect', async (c) => {
  const session = await readSession(c.env, c.req.raw);
  if (!session) return c.redirect('/login', 302);
  return startFlow(c, 'connect', session.idHash);
});

auth.get('/callback', async (c) => {
  const sealed = getCookie(c, FLOW_COOKIE);
  deleteCookie(c, FLOW_COOKIE, cookieOptions(c.req.raw));
  const raw = sealed ? await open(c.env.TOKEN_ENC_KEY!, sealed, FLOW_CONTEXT) : null;
  const flow = raw ? (JSON.parse(raw) as Flow) : null;
  const back = (error: string) =>
    c.redirect(`${flow?.purpose === 'connect' ? '/account' : '/login'}?error=${error}`, 302);

  if (!flow || flow.expires < Date.now() || c.req.query('state') !== flow.state) return back('state');
  const code = c.req.query('code');
  if (!code) return back('cancelled');

  const google = new Google();
  try {
    const tokens = await google.token({
      grant_type: 'authorization_code',
      code,
      code_verifier: flow.verifier,
      client_id: c.env.GOOGLE_CLIENT_ID!,
      client_secret: c.env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: redirectUri(c.req.raw),
    });

    if (flow.purpose === 'login') {
      if (!tokens.id_token) return back('google');
      const identity = await google.verifyIdToken(tokens.id_token, c.env.GOOGLE_CLIENT_ID!, flow.nonce);
      const userId = await userForGoogleAccount(c.env, identity.sub, identity.email);
      if (!userId) return back('not_allowed');
      await startSession(c, userId);
      return c.redirect('/', 302);
    }

    const session = await readSession(c.env, c.req.raw);
    if (!session || session.idHash !== flow.session) return back('state');
    const granted = (tokens.scope ?? '').split(' ');
    if (!YOUTUBE_SCOPES.every((scope) => granted.includes(scope))) return back('scopes');
    if (!tokens.refresh_token) return back('google');
    const channel = await google.myChannel(tokens.access_token);
    if (!channel) return back('no_channel');
    // Picking the wrong channel must not mix its videos into the existing data.
    const expected = c.env.YOUTUBE_UPLOADS_PLAYLIST_ID;
    if (session.userId === DEFAULT_USER_ID && expected && channel.uploads !== expected) return back('wrong_channel');

    // Reconnecting a different channel starts its backfill and reach job over.
    await c.env.DB.prepare(
      `INSERT INTO youtube_connections
         (user_id, channel_id, channel_title, uploads_playlist_id, refresh_token, status, connected_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?)
       ON CONFLICT (user_id) DO UPDATE SET
         backfill_done = CASE WHEN channel_id = excluded.channel_id THEN backfill_done ELSE 0 END,
         backfill_page_token = CASE WHEN channel_id = excluded.channel_id THEN backfill_page_token END,
         reach_job_id = CASE WHEN channel_id = excluded.channel_id THEN reach_job_id END,
         channel_id = excluded.channel_id, channel_title = excluded.channel_title,
         uploads_playlist_id = excluded.uploads_playlist_id, refresh_token = excluded.refresh_token,
         status = 'active', connected_at = excluded.connected_at, last_error = NULL`
    )
      .bind(
        session.userId,
        channel.id,
        channel.title,
        channel.uploads,
        await seal(c.env.TOKEN_ENC_KEY!, tokens.refresh_token, tokenContext(session.userId)),
        new Date().toISOString()
      )
      .run();
    return c.redirect('/account?connected=1', 302);
  } catch (err) {
    console.error('OAuth callback failed:', err instanceof GoogleError ? err.message : 'unexpected error');
    return back('google');
  }
});

async function startSession(c: Context<Env>, userId: string) {
  const token = randomToken();
  const previous = getCookie(c, sessionCookieName(c.req.raw));
  const now = new Date();
  await c.env.DB.batch([
    // Replace this browser's session and clear the user's expired ones.
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND (id_hash = ? OR expires_at <= ?)').bind(
      userId,
      previous ? await sha256(previous) : '',
      now.toISOString()
    ),
    c.env.DB.prepare('INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(
      await sha256(token),
      userId,
      new Date(now.getTime() + SESSION_SECONDS * 1000).toISOString()
    ),
  ]);
  setCookie(c, sessionCookieName(c.req.raw), token, { ...cookieOptions(c.req.raw), maxAge: SESSION_SECONDS });
}

auth.post('/logout', async (c) => {
  if (isCrossSiteWrite(c.req.raw)) return c.json({ error: 'cross-site request refused' }, 403);
  const session = await readSession(c.env, c.req.raw);
  if (session) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE id_hash = ? AND user_id = ?')
      .bind(session.idHash, session.userId)
      .run();
  }
  deleteCookie(c, sessionCookieName(c.req.raw), cookieOptions(c.req.raw));
  return c.body(null, 204);
});

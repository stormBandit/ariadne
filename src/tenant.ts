// The single place that decides whose data a request (or cron run) works on.
// Every query filters by the userId returned here.
//
// Sign-in is opt-in. With no Google client configured there is one tenant,
// configured in wrangler.toml, and no login. With one configured, the user is
// whoever the session cookie belongs to.

import { isValidKey, sha256 } from './crypto';

export const DEFAULT_USER_ID = 'dalton';

export interface Tenant {
  userId: string;
  uploadsPlaylistId: string;
}

export interface TenantEnv {
  DB: D1Database;
  YOUTUBE_UPLOADS_PLAYLIST_ID: string;
  // Server configuration (tests use it to act as a second user). It must never
  // be read from anything the client sends, and is ignored once sign-in is on.
  TENANT_ID?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  OWNER_EMAIL?: string;
  ALLOWED_EMAILS?: string;
  TOKEN_ENC_KEY?: string;
}

// Either Google value turns sign-in on. A half-finished setup must lock the app
// (see authProblems), never leave it open.
export function authEnabled(env: TenantEnv): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_SECRET);
}

export function authProblems(env: TenantEnv): string[] {
  const problems: string[] = [];
  if (!env.GOOGLE_CLIENT_ID) problems.push('GOOGLE_CLIENT_ID is not set');
  if (!env.GOOGLE_CLIENT_SECRET) problems.push('GOOGLE_CLIENT_SECRET is not set');
  if (!env.OWNER_EMAIL) problems.push('OWNER_EMAIL is not set');
  if (!isValidKey(env.TOKEN_ENC_KEY)) problems.push('TOKEN_ENC_KEY must be 32 random bytes, base64 encoded');
  return problems;
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();

export function isOwnerEmail(env: TenantEnv, email: string): boolean {
  return Boolean(env.OWNER_EMAIL) && normalizeEmail(email) === normalizeEmail(env.OWNER_EMAIL!);
}

// Sign-up is closed: only the owner and addresses listed in ALLOWED_EMAILS.
export function isAllowedAccount(env: TenantEnv, userId: string, email: string): boolean {
  if (userId === DEFAULT_USER_ID) return isOwnerEmail(env, email);
  return (env.ALLOWED_EMAILS ?? '')
    .split(',')
    .map(normalizeEmail)
    .filter(Boolean)
    .includes(normalizeEmail(email));
}

// Finds or creates the user for a verified Google identity; null means this
// account may not sign in. Only OWNER_EMAIL can claim the existing data, and
// once claimed it stays bound to that Google account id.
export async function userForGoogleAccount(env: TenantEnv, sub: string, email: string): Promise<string | null> {
  const now = new Date().toISOString();
  const known = await env.DB.prepare('SELECT user_id FROM users WHERE google_sub = ?')
    .bind(sub)
    .first<{ user_id: string }>();
  if (known) {
    if (!isAllowedAccount(env, known.user_id, email)) return null;
    await env.DB.prepare('UPDATE users SET email = ?, last_login_at = ? WHERE user_id = ?')
      .bind(email, now, known.user_id)
      .run();
    return known.user_id;
  }

  const userId = isOwnerEmail(env, email) ? DEFAULT_USER_ID : `u_${crypto.randomUUID()}`;
  if (!isAllowedAccount(env, userId, email)) return null;
  const { meta } = await env.DB.prepare(
    'INSERT OR IGNORE INTO users (user_id, google_sub, email, last_login_at) VALUES (?, ?, ?, ?)'
  )
    .bind(userId, sub, email, now)
    .run();
  return meta.changes > 0 ? userId : null;
}

export interface Session {
  userId: string;
  email: string;
  idHash: string;
}

export function sessionCookieName(request: Request): string {
  // __Host- requires Secure, which a plain-http localhost can't rely on.
  return new URL(request.url).protocol === 'https:' ? '__Host-ariadne_session' : 'ariadne_session';
}

function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=') || null;
  }
  return null;
}

// The one lookup that can't filter by user: it is what establishes the user.
export async function readSession(env: TenantEnv, request: Request): Promise<Session | null> {
  const token = readCookie(request, sessionCookieName(request));
  if (!token) return null;
  const idHash = await sha256(token);
  const row = await env.DB.prepare(
    `SELECT s.user_id, u.email FROM sessions s JOIN users u ON u.user_id = s.user_id
     WHERE s.id_hash = ? AND s.expires_at > ?`
  )
    .bind(idHash, new Date().toISOString())
    .first<{ user_id: string; email: string }>();
  // Rechecked every request, so removing an address locks it out at once.
  if (!row || !isAllowedAccount(env, row.user_id, row.email)) return null;
  return { userId: row.user_id, email: row.email, idHash };
}

// The connected channel's uploads playlist. The owner falls back to the one in
// wrangler.toml; anyone else has none until they connect a channel.
async function tenantFor(env: TenantEnv, userId: string): Promise<Tenant> {
  const row = await env.DB.prepare('SELECT uploads_playlist_id FROM youtube_connections WHERE user_id = ?')
    .bind(userId)
    .first<{ uploads_playlist_id: string }>();
  const fallback = userId === DEFAULT_USER_ID ? env.YOUTUBE_UPLOADS_PLAYLIST_ID : '';
  return { userId, uploadsPlaylistId: row?.uploads_playlist_id || fallback };
}

// null means sign-in is on and this request has no valid session.
export async function resolveTenant(env: TenantEnv, request: Request): Promise<Tenant | null> {
  if (!authEnabled(env)) {
    return { userId: env.TENANT_ID ?? DEFAULT_USER_ID, uploadsPlaylistId: env.YOUTUBE_UPLOADS_PLAYLIST_ID };
  }
  if (authProblems(env).length > 0) return null;
  const session = await readSession(env, request);
  return session ? tenantFor(env, session.userId) : null;
}

// Users with a connected channel who may still sign in, so that removing an
// address from ALLOWED_EMAILS also stops the background syncs for it.
export async function connectedUsers(env: TenantEnv) {
  const { results } = await env.DB.prepare(
    `SELECT c.user_id, c.status, c.backfill_done, u.email FROM youtube_connections c
     JOIN users u ON u.user_id = c.user_id ORDER BY c.last_synced_at ASC NULLS FIRST`
  ).all<{ user_id: string; status: string; backfill_done: number; email: string }>();
  return results.filter((r) => isAllowedAccount(env, r.user_id, r.email));
}

// Every tenant the scheduled sync should run for.
export async function listTenants(env: TenantEnv): Promise<Tenant[]> {
  if (!authEnabled(env)) {
    return [{ userId: env.TENANT_ID ?? DEFAULT_USER_ID, uploadsPlaylistId: env.YOUTUBE_UPLOADS_PLAYLIST_ID }];
  }
  const tenants = [await tenantFor(env, DEFAULT_USER_ID)];
  for (const { user_id: userId } of await connectedUsers(env)) {
    if (userId !== DEFAULT_USER_ID) tenants.push(await tenantFor(env, userId));
  }
  return tenants.filter((t) => t.uploadsPlaylistId);
}

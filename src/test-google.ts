// Test helpers for signed-in behaviour: a mock Google and a tiny browser that
// keeps cookies. All addresses and ids are made up; nothing leaves the test.

import { env, fetchMock } from 'cloudflare:test';
import { expect } from 'vitest';
import { base64Url } from './crypto';
import { app } from './index';

export const CLIENT_ID = 'test-client.apps.googleusercontent.com';
export const ORIGIN = 'http://localhost';
export const OWNER = 'owner@example.com';
export const YT_SCOPES =
  'https://www.googleapis.com/auth/yt-analytics.readonly https://www.googleapis.com/auth/youtube.readonly';

export function authEnv(overrides: Record<string, string> = {}) {
  return {
    ...env,
    YOUTUBE_UPLOADS_PLAYLIST_ID: 'UUowner',
    GOOGLE_CLIENT_ID: CLIENT_ID,
    GOOGLE_CLIENT_SECRET: 'test-secret',
    OWNER_EMAIL: OWNER,
    TOKEN_ENC_KEY: btoa('k'.repeat(32)),
    ...overrides,
  };
}

export class Browser {
  cookies = new Map<string, string>();
  constructor(public env: ReturnType<typeof authEnv> = authEnv()) {}

  async request(method: string, path: string, options: { headers?: Record<string, string>; origin?: string | null } = {}) {
    const headers: Record<string, string> = { ...options.headers };
    const origin = options.origin === undefined ? ORIGIN : options.origin;
    if (method !== 'GET' && origin !== null) headers.Origin = origin;
    if (this.cookies.size > 0) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await app.request(`${ORIGIN}${path}`, { method, headers }, this.env);
    for (const line of (res.headers as unknown as { getSetCookie(): string[] }).getSetCookie()) {
      const [pair] = line.split(';');
      const name = pair.slice(0, pair.indexOf('='));
      const value = pair.slice(pair.indexOf('=') + 1);
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    return res;
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string) => this.request('POST', path);
}

let keys: CryptoKeyPair | undefined;

async function keyPair(): Promise<CryptoKeyPair> {
  keys ??= (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify']
  )) as CryptoKeyPair;
  return keys;
}

export async function idToken(claims: Record<string, unknown>, header: Record<string, unknown> = {}) {
  const encode = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));
  const head = encode({ alg: 'RS256', kid: 'test-key', ...header });
  const now = Math.floor(Date.now() / 1000);
  const body = encode({
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    iat: now,
    exp: now + 3600,
    email_verified: true,
    ...claims,
  });
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    (await keyPair()).privateKey,
    new TextEncoder().encode(`${head}.${body}`)
  );
  return `${head}.${body}.${base64Url(new Uint8Array(signature))}`;
}

export function mockGoogle(
  origin: string,
  path: RegExp,
  body: unknown,
  options: { method?: string; status?: number; check?: (body: string, path: string) => void } = {}
) {
  fetchMock
    .get(origin)
    .intercept({ path, method: options.method ?? 'GET' })
    .reply(options.status ?? 200, (opts) => {
      options.check?.(String(opts.body ?? ''), opts.path);
      return typeof body === 'string' ? body : JSON.stringify(body);
    });
}

export function mockToken(body: unknown, options: { status?: number; check?: (params: URLSearchParams) => void } = {}) {
  mockGoogle('https://oauth2.googleapis.com', /^\/token$/, body, {
    method: 'POST',
    status: options.status,
    check: (sent) => options.check?.(new URLSearchParams(sent)),
  });
}

export async function mockCerts() {
  const jwk = (await crypto.subtle.exportKey('jwk', (await keyPair()).publicKey)) as JsonWebKey;
  mockGoogle('https://www.googleapis.com', /^\/oauth2\/v3\/certs/, { keys: [{ ...jwk, kid: 'test-key' }] });
}

// Runs the first half of a flow and returns what was sent to Google.
export async function begin(browser: Browser, path: '/auth/login' | '/auth/connect') {
  const res = await browser.get(path);
  expect(res.status).toBe(302);
  return new URL(res.headers.get('Location')!);
}

export async function signIn(browser: Browser, email = OWNER, sub = `sub-${email}`) {
  const url = await begin(browser, '/auth/login');
  mockToken({ access_token: 'at', id_token: await idToken({ sub, email, nonce: url.searchParams.get('nonce') }) });
  await mockCerts();
  return browser.get(`/auth/callback?code=c&state=${url.searchParams.get('state')}`);
}

export async function connect(
  browser: Browser,
  tokens: Record<string, unknown> = {},
  uploads: string | null = 'UUowner'
) {
  const url = await begin(browser, '/auth/connect');
  const sent = { access_token: 'at', refresh_token: 'rt-secret', scope: YT_SCOPES, ...tokens };
  mockToken(sent);
  const reachesChannelLookup =
    Boolean(sent.refresh_token) && YT_SCOPES.split(' ').every((s) => String(sent.scope).includes(s));
  if (reachesChannelLookup) {
    mockGoogle('https://www.googleapis.com', /^\/youtube\/v3\/channels/, {
      items: uploads
        ? [{ id: `UC-${uploads}`, snippet: { title: 'Sample Channel' }, contentDetails: { relatedPlaylists: { uploads } } }]
        : [],
    });
  }
  return browser.get(`/auth/callback?code=c&state=${url.searchParams.get('state')}`);
}

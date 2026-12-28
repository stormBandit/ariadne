import { env, fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { OFFLINE_MESSAGE } from './connectivity';
import { app } from './index';
import { applySchema } from './test-schema';

beforeAll(async () => {
  await applySchema(env.DB);
  fetchMock.activate();
  fetchMock.disableNetConnect();
});

afterEach(() => fetchMock.assertNoPendingInterceptors());

// What workerd reports when the machine has no network.
const networkError = new Error('internal error; reference = abc123');

function google() {
  return fetchMock.get('https://www.googleapis.com');
}

describe('GET /api/connectivity', () => {
  it('reports online for any HTTP response, even an error status', async () => {
    google().intercept({ path: '/', method: 'HEAD' }).reply(404, '');
    const res = await app.request('/api/connectivity', {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ online: true });
  });

  it('reports offline when the request gets no response', async () => {
    google().intercept({ path: '/', method: 'HEAD' }).replyWithError(networkError);
    const res = await app.request('/api/connectivity', {}, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ online: false });
  });
});

describe('POST /api/sync/youtube without a connection', () => {
  it('returns a plain offline message instead of the internal error', async () => {
    google().intercept({ path: /\/youtube\/v3\/playlistItems/ }).replyWithError(networkError);
    const res = await app.request('/api/sync/youtube', { method: 'POST' }, env);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: OFFLINE_MESSAGE, code: 'offline' });
  });

  it('does the same when the connection drops partway through a sync', async () => {
    google()
      .intercept({ path: /\/youtube\/v3\/playlistItems/ })
      .reply(200, {
        items: [{ snippet: { title: 'Sample', publishedAt: '2026-01-01T00:00:00Z', resourceId: { videoId: 's1' } } }],
      });
    google().intercept({ path: /\/youtube\/v3\/videos/ }).reply(200, { items: [] });
    fetchMock.get('https://www.youtube.com').intercept({ path: '/shorts/s1' }).replyWithError(networkError);
    const res = await app.request('/api/sync/youtube', { method: 'POST' }, env);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: OFFLINE_MESSAGE, code: 'offline' });
  });
});

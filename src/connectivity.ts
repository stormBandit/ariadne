import { Hono } from 'hono';

// Nice to Have #1: tell "we have no internet" apart from every other failure.

export const OFFLINE_MESSAGE = "It looks like you aren't connected to the internet. Check your connection and try again.";

export class UpstreamUnreachableError extends Error {
  constructor() {
    super(OFFLINE_MESSAGE);
  }
}

// fetch only rejects when no HTTP response arrived at all (no network, DNS
// failure, refused connection). workerd words that as "internal error;
// reference = ...", which means nothing to a user, so it's replaced here. An
// error *status* from the upstream is left for the caller to report.
export async function upstreamFetch(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (err) {
    console.error('Upstream unreachable:', err);
    throw new UpstreamUnreachableError();
  }
}

export const connectivity = new Hono();

// Whether the Worker can reach Google, which is what Sync needs. Any HTTP
// status counts (the root path is a 404): no API key is sent and no quota used.
connectivity.get('/', async (c) => {
  c.header('Cache-Control', 'no-store');
  try {
    await upstreamFetch('https://www.googleapis.com/', { method: 'HEAD', signal: AbortSignal.timeout(5000) });
    return c.json({ online: true });
  } catch {
    return c.json({ online: false });
  }
});

// Calls to Google: OAuth, ID token verification, and the YouTube Data,
// Analytics and Reporting APIs. Every call goes through a Google instance so a
// run can count its subrequests (Workers Free allows 50 per invocation).
// Error messages carry only a status and an error code, never a token or body.

import { base64Decode } from './crypto';

export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const LOGIN_SCOPES = ['openid', 'email'];
export const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/yt-analytics.readonly',
  'https://www.googleapis.com/auth/youtube.readonly',
];
export const REACH_REPORT_TYPE = 'channel_reach_basic_a1';

const DATA_API = 'https://www.googleapis.com/youtube/v3';
const REPORTING_API = 'https://youtubereporting.googleapis.com/v1';

export class GoogleError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string
  ) {
    super(message);
  }
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  scope?: string;
}

export interface Report {
  id: string;
  startTime: string;
  createTime: string;
  downloadUrl: string;
}

export class Google {
  calls = 0;

  private async request(what: string, url: string | URL, init?: RequestInit): Promise<Response> {
    this.calls++;
    let res: Response;
    try {
      res = await fetch(url.toString(), init);
    } catch {
      throw new GoogleError(`Could not reach Google (${what})`, 0);
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string | { status?: string } } | null;
      const code = typeof body?.error === 'string' ? body.error : body?.error?.status;
      throw new GoogleError(`Google ${what} failed: ${res.status}${code ? ` ${code}` : ''}`, res.status, code);
    }
    return res;
  }

  private async json<T>(what: string, url: string | URL, init?: RequestInit): Promise<T> {
    const res = await this.request(what, url, init);
    try {
      return (await res.json()) as T;
    } catch {
      throw new GoogleError(`Google ${what} returned an unreadable response`, res.status);
    }
  }

  private auth(accessToken: string): RequestInit {
    return { headers: { Authorization: `Bearer ${accessToken}` } };
  }

  async token(params: Record<string, string>): Promise<TokenResponse> {
    const body = await this.json<TokenResponse>('token exchange', 'https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    });
    if (!body.access_token) throw new GoogleError('Google token response had no access token', 502);
    return body;
  }

  async revoke(token: string): Promise<void> {
    await this.request('token revoke', 'https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
    });
  }

  // Checks signature, issuer, audience, expiry and nonce, per
  // https://developers.google.com/identity/openid-connect/openid-connect
  async verifyIdToken(idToken: string, clientId: string, nonce: string): Promise<{ sub: string; email: string }> {
    const fail = () => new GoogleError('Google ID token is not valid', 401, 'invalid_id_token');
    const parts = idToken.split('.');
    if (parts.length !== 3) throw fail();
    let header: { alg?: string; kid?: string };
    let claims: Record<string, unknown>;
    let signature: Uint8Array;
    try {
      const decode = (part: string) => JSON.parse(new TextDecoder().decode(base64Decode(part)));
      header = decode(parts[0]);
      claims = decode(parts[1]);
      signature = base64Decode(parts[2]);
    } catch {
      throw fail();
    }
    if (header.alg !== 'RS256') throw fail();

    const { keys } = await this.json<{ keys?: Array<JsonWebKey & { kid?: string }> }>(
      'signing keys',
      'https://www.googleapis.com/oauth2/v3/certs'
    );
    const jwk = keys?.find((k) => k.kid === header.kid);
    if (!jwk) throw fail();
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, [
      'verify',
    ]);
    const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, signed))) throw fail();

    const now = Date.now() / 1000;
    const skew = 60;
    if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') throw fail();
    if (claims.aud !== clientId) throw fail();
    if (claims.azp !== undefined && claims.azp !== clientId) throw fail();
    if (typeof claims.exp !== 'number' || claims.exp < now - skew) throw fail();
    if (typeof claims.iat !== 'number' || claims.iat > now + skew) throw fail();
    if (claims.nonce !== nonce) throw fail();
    if (claims.email_verified !== true || typeof claims.email !== 'string') throw fail();
    if (typeof claims.sub !== 'string' || !claims.sub) throw fail();
    return { sub: claims.sub, email: claims.email };
  }

  async myChannel(accessToken: string) {
    const body = await this.json<{
      items?: Array<{
        id?: string;
        snippet?: { title?: string };
        contentDetails?: { relatedPlaylists?: { uploads?: string } };
      }>;
    }>('channel lookup', `${DATA_API}/channels?part=snippet,contentDetails&mine=true`, this.auth(accessToken));
    const item = body.items?.[0];
    const uploads = item?.contentDetails?.relatedPlaylists?.uploads;
    return item?.id && uploads ? { id: item.id, title: item.snippet?.title ?? item.id, uploads } : null;
  }

  async uploadsPage(accessToken: string, playlistId: string, pageSize: number, pageToken: string | null) {
    const url = new URL(`${DATA_API}/playlistItems`);
    url.searchParams.set('part', 'snippet');
    url.searchParams.set('playlistId', playlistId);
    url.searchParams.set('maxResults', String(pageSize));
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    return this.json<{
      nextPageToken?: string;
      items?: Array<{ snippet?: { resourceId?: { videoId?: string } } }>;
    }>('upload list', url, this.auth(accessToken));
  }

  async videos(accessToken: string, ids: string[]) {
    const url = new URL(`${DATA_API}/videos`);
    url.searchParams.set('part', 'snippet,status');
    url.searchParams.set('id', ids.join(','));
    const body = await this.json<{
      items?: Array<{
        id?: string;
        status?: { privacyStatus?: string };
        snippet?: {
          title?: string;
          publishedAt?: string;
          thumbnails?: { maxres?: { url?: string }; high?: { url?: string } };
        };
      }>;
    }>('video lookup', url, this.auth(accessToken));
    return body.items ?? [];
  }

  // YouTube Analytics API reports.query. Returns one object per row, keyed by
  // column name; no rows at all means no data.
  async analytics(accessToken: string, params: Record<string, string>) {
    const url = new URL('https://youtubeanalytics.googleapis.com/v2/reports');
    url.searchParams.set('ids', 'channel==MINE');
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const body = await this.json<{ columnHeaders?: Array<{ name: string }>; rows?: unknown[][] }>(
      'analytics query',
      url,
      this.auth(accessToken)
    );
    const names = (body.columnHeaders ?? []).map((h) => h.name);
    return (body.rows ?? []).map(
      (row) => Object.fromEntries(names.map((name, i) => [name, row[i]])) as Record<string, string | number>
    );
  }

  // The reach job is what makes YouTube start producing impression reports, so
  // it is created once and then reused.
  async reachJobId(accessToken: string): Promise<string> {
    const list = await this.json<{ jobs?: Array<{ id: string; reportTypeId: string }> }>(
      'reporting job list',
      `${REPORTING_API}/jobs`,
      this.auth(accessToken)
    );
    const existing = list.jobs?.find((j) => j.reportTypeId === REACH_REPORT_TYPE);
    if (existing) return existing.id;
    const created = await this.json<{ id: string }>('reporting job create', `${REPORTING_API}/jobs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reportTypeId: REACH_REPORT_TYPE, name: 'ariadne reach' }),
    });
    return created.id;
  }

  async reports(accessToken: string, jobId: string, maxPages = 3): Promise<Report[]> {
    const all: Report[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const url = new URL(`${REPORTING_API}/jobs/${encodeURIComponent(jobId)}/reports`);
      if (pageToken) url.searchParams.set('pageToken', pageToken);
      const body = await this.json<{ reports?: Report[]; nextPageToken?: string }>(
        'report list',
        url,
        this.auth(accessToken)
      );
      all.push(...(body.reports ?? []));
      pageToken = body.nextPageToken;
      if (!pageToken) break;
    }
    return all;
  }

  async downloadReport(accessToken: string, downloadUrl: string): Promise<string> {
    // The token only ever goes to Google, whatever the listing says.
    const url = new URL(downloadUrl);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.googleapis.com')) {
      throw new GoogleError('Report download URL is not a Google address', 502);
    }
    return (await this.request('report download', url, this.auth(accessToken))).text();
  }
}

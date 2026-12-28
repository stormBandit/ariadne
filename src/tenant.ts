// The single place that decides whose data a request (or cron run) works on.
// Every query filters by the userId returned here. Until sign-in lands (C2)
// there is one tenant, configured in wrangler.toml; C2 replaces the bodies of
// these two functions with the signed-in user and their connected channel.

export const DEFAULT_USER_ID = 'dalton';

export interface Tenant {
  userId: string;
  uploadsPlaylistId: string;
}

// TENANT_ID is server configuration (tests use it to act as a second user).
// It must never be read from anything the client sends.
export interface TenantEnv {
  YOUTUBE_UPLOADS_PLAYLIST_ID: string;
  TENANT_ID?: string;
}

export function resolveTenant(env: TenantEnv): Tenant {
  return { userId: env.TENANT_ID ?? DEFAULT_USER_ID, uploadsPlaylistId: env.YOUTUBE_UPLOADS_PLAYLIST_ID };
}

// Every tenant the scheduled sync should run for.
export function listTenants(env: TenantEnv): Tenant[] {
  return [resolveTenant(env)];
}

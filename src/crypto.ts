// WebCrypto helpers for sign-in: random ids, hashing, and AES-GCM sealing of
// the refresh token and the short-lived OAuth flow cookie.

const encoder = new TextEncoder();

export function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64Decode(value: string): Uint8Array {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export function randomToken(byteLength = 32): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export async function sha256(value: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
}

export function isValidKey(key: string | undefined): boolean {
  if (!key) return false;
  try {
    return base64Decode(key.trim()).length === 32;
  } catch {
    return false;
  }
}

function importKey(key: string) {
  return crypto.subtle.importKey('raw', base64Decode(key.trim()), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// `context` is authenticated but not stored, so a sealed value copied to
// another user's row (or used as a different kind of value) won't open.
export async function seal(key: string, plaintext: string, context: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(context) },
    await importKey(key),
    encoder.encode(plaintext)
  );
  return `v1.${base64Url(iv)}.${base64Url(new Uint8Array(sealed))}`;
}

// Returns null for anything that doesn't decrypt cleanly.
export async function open(key: string, value: string, context: string): Promise<string | null> {
  const [version, iv, data] = value.split('.');
  if (version !== 'v1' || !iv || !data) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64Decode(iv), additionalData: encoder.encode(context) },
      await importKey(key),
      base64Decode(data)
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

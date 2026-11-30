const TOKEN_LIFETIME_SECONDS = 24 * 60 * 60;
const encoder = new TextEncoder();
const keyCheckMessage = encoder.encode('huki-maintenance-bypass-key-v1');

export const MAINTENANCE_BYPASS_COOKIE_NAME = 'huki_bypass_token';

export function getMaintenanceBypassKey(): string | null {
  const key = process.env.MAINTENANCE_BYPASS_KEY?.trim();
  return key && encoder.encode(key).byteLength >= 32 ? key : null;
}

async function importHmacKey(value: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(value),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(value: string): ArrayBuffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;

  try {
    const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
    const buffer = new ArrayBuffer(binary.length);
    const bytes = new Uint8Array(buffer);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return buffer;
  } catch {
    return null;
  }
}

export async function matchesMaintenanceBypassKey(candidate: string, expected: string): Promise<boolean> {
  if (!candidate || encoder.encode(candidate).byteLength > 1_024) return false;

  const [candidateKey, expectedKey] = await Promise.all([
    importHmacKey(candidate),
    importHmacKey(expected),
  ]);
  const candidateSignature = await crypto.subtle.sign('HMAC', candidateKey, keyCheckMessage);
  return crypto.subtle.verify('HMAC', expectedKey, candidateSignature, keyCheckMessage);
}

export async function createMaintenanceBypassToken(
  secret: string,
  now = Date.now(),
): Promise<string> {
  const expiresAt = Math.floor(now / 1000) + TOKEN_LIFETIME_SECONDS;
  const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  const payload = `${expiresAt}.${nonce}`;
  const key = await importHmacKey(secret);
  const signature = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(payload)),
  );

  return `${payload}.${toBase64Url(signature)}`;
}

export async function verifyMaintenanceBypassToken(
  token: string,
  secret: string,
  now = Date.now(),
): Promise<boolean> {
  if (token.length > 128) return false;

  const parts = token.split('.');
  if (parts.length !== 3) return false;

  const [expiresAtText, nonce, signatureText] = parts;
  if (!/^\d+$/.test(expiresAtText) || !/^[A-Za-z0-9_-]{22}$/.test(nonce)) return false;

  const expiresAt = Number(expiresAtText);
  const nowSeconds = Math.floor(now / 1000);
  if (
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= nowSeconds ||
    expiresAt > nowSeconds + TOKEN_LIFETIME_SECONDS + 60
  ) {
    return false;
  }

  const signature = fromBase64Url(signatureText);
  if (!signature || signature.byteLength !== 32) return false;

  const key = await importHmacKey(secret);
  return crypto.subtle.verify(
    'HMAC',
    key,
    signature,
    encoder.encode(`${expiresAtText}.${nonce}`),
  );
}

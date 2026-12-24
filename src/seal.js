// seal.js — "sealed envelopes".
//
// This server keeps no database. Everything it needs to remember between two
// requests is packed into a small JSON object, encrypted, and handed to the
// other side to hold (as a client id, a sign-in code, or a token). When it
// comes back we decrypt it. Nobody without SEAL_KEY can read or change it.
//
// AES-GCM does two jobs at once: it hides the contents, and it refuses to
// decrypt anything that was altered by even one bit.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class SealError extends Error {}

export function toBase64Url(bytes) {
  let binary = '';
  for (const b of new Uint8Array(bytes)) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) throw new SealError('not base64url');
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export function randomToken(byteLength = 16) {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export async function sha256Base64Url(text) {
  return toBase64Url(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

/** Compare two strings without stopping early at the first difference. */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const keyCache = new Map();

async function keyFor(secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new SealError('SEAL_KEY must be at least 32 characters');
  }
  if (!keyCache.has(secret)) {
    // Hash the secret so any long random string becomes exactly 256 bits.
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode('side-by-side-health-mcp/v1:' + secret));
    keyCache.set(secret, await crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']));
  }
  return keyCache.get(secret);
}

/**
 * Encrypt `data` into a URL-safe string.
 * `kind` names what the envelope is for ("code", "access", ...). It is mixed
 * into the encryption, so an envelope of one kind can never be used as another.
 * `ttlSeconds` of 0 means it never expires.
 */
export async function seal(secret, kind, data, ttlSeconds, now = Date.now()) {
  const payload = { d: data, x: ttlSeconds ? Math.floor(now / 1000) + ttlSeconds : 0 };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(kind) },
    await keyFor(secret),
    encoder.encode(JSON.stringify(payload)),
  );
  const out = new Uint8Array(12 + cipher.byteLength);
  out.set(iv);
  out.set(new Uint8Array(cipher), 12);
  return toBase64Url(out);
}

/** Decrypt an envelope made by seal(). Throws SealError if forged, wrong kind or expired. */
export async function unseal(secret, kind, token, now = Date.now()) {
  if (typeof token !== 'string' || token.length < 40 || token.length > 6000) throw new SealError('bad envelope');
  const bytes = fromBase64Url(token);
  let payload;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: encoder.encode(kind) },
      await keyFor(secret),
      bytes.slice(12),
    );
    payload = JSON.parse(decoder.decode(plain));
  } catch {
    throw new SealError('envelope could not be opened');
  }
  if (payload.x && payload.x < Math.floor(now / 1000)) throw new SealError('envelope expired');
  return payload.d;
}

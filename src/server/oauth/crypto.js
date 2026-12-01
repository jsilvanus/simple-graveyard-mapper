// Opaque tokens, their storage hash, PKCE and CSRF helpers for the OAuth
// server. Tokens are random and only their SHA-256 is ever stored.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

/** @param {number} [bytes] @returns {string} URL-safe random token */
export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

/** @param {string} token @returns {string} 64 hex characters, the stored form */
export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

/** @returns {string} a new client id for a dynamically registered client */
export function newDcrClientId() {
  return `urn:sigma:client:${randomUUID()}`;
}

/**
 * PKCE (RFC 7636) with the S256 method only.
 * @param {string} verifier
 * @param {string} challenge
 * @returns {boolean}
 */
export function verifyS256(verifier, challenge) {
  if (typeof verifier !== 'string' || verifier.length < 43 || verifier.length > 128) return false;
  const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  const expected = Buffer.from(String(challenge));
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

/**
 * A CSRF token for a consent form: nonce.signature, bound to the request it
 * was rendered for (the hash of the signed OAuth parameters).
 * @param {string} secret
 * @param {string} binding
 * @returns {string}
 */
export function issueCsrf(secret, binding) {
  const nonce = randomToken(16);
  return `${nonce}.${hmac(secret, nonce, binding)}`;
}

/**
 * @param {string} secret
 * @param {string | undefined} token
 * @param {string} binding
 * @returns {boolean}
 */
export function checkCsrf(secret, token, binding) {
  if (typeof token !== 'string') return false;
  const [nonce, signature] = token.split('.');
  if (!nonce || !signature) return false;
  const expected = Buffer.from(hmac(secret, nonce, binding));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function hmac(secret, nonce, binding) {
  return createHmac('sha256', secret).update(`csrf|${binding}|${nonce}`).digest('base64url');
}

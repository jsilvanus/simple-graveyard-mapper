// Client ID Metadata Documents (CIMD): a client's client_id is an https URL
// whose JSON document names the client and its redirect URIs. The server
// fetches it with SSRF limits: https only, public addresses only, a short
// timeout, a small size limit and at most three redirects.
import { lookup } from 'node:dns/promises';

const MAX_BYTES = 64 * 1024;
const TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;

/**
 * @param {unknown} clientId
 * @returns {boolean} true for an https URL without userinfo, query or fragment
 *   and with a path other than "/"
 */
export function isCimdClientId(clientId) {
  if (typeof clientId !== 'string') return false;
  try {
    const url = new URL(clientId);
    return (
      url.protocol === 'https:' &&
      url.pathname !== '/' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      // Dot segments are normalised away by URL, so look at the raw text.
      !/(^|\/)\.{1,2}(\/|$)/.test(clientId.slice(url.origin.length))
    );
  } catch {
    return false;
  }
}

/**
 * @param {string} clientId
 * @param {{ fetchImpl?: typeof fetch, resolve?: typeof lookup }} [deps] for tests
 * @returns {Promise<{ client_id: string, client_name: string, redirect_uris: string[] }>}
 */
export async function fetchCimdMetadata(clientId, { fetchImpl = fetch, resolve = lookup } = {}) {
  if (!isCimdClientId(clientId)) throw new Error('Invalid CIMD client_id');
  let current = new URL(clientId);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicHost(current.hostname, resolve);
    const response = await fetchImpl(current, {
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location || hop === MAX_REDIRECTS) throw new Error('Invalid CIMD redirect');
      current = new URL(location, current);
      if (!isCimdClientId(current.toString())) throw new Error('Invalid CIMD redirect');
      continue;
    }
    if (!response.ok) throw new Error('Unable to fetch CIMD document');
    const declared = response.headers.get('content-length');
    if (declared && Number(declared) > MAX_BYTES) throw new Error('CIMD document is too large');
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('CIMD document is too large');
    return parseCimdDocument(text, clientId);
  }
  throw new Error('Unable to fetch CIMD document');
}

/**
 * Validates the document text against the client id it was fetched for.
 * @param {string} text
 * @param {string} clientId
 */
export function parseCimdDocument(text, clientId) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('Invalid CIMD document');
  }
  if (!value || typeof value !== 'object') throw new Error('Invalid CIMD document');
  const doc = /** @type {Record<string, unknown>} */ (value);
  if (
    doc.client_id !== clientId ||
    typeof doc.client_name !== 'string' ||
    !Array.isArray(doc.redirect_uris) ||
    doc.redirect_uris.length === 0 ||
    doc.redirect_uris.some((uri) => typeof uri !== 'string')
  ) {
    throw new Error('Invalid CIMD document');
  }
  const redirectUris = /** @type {string[]} */ (doc.redirect_uris);
  if (!redirectUris.every(isAllowedRedirectUri)) throw new Error('Invalid CIMD redirect_uris');
  return {
    client_id: clientId,
    client_name: doc.client_name.slice(0, 200),
    redirect_uris: redirectUris,
  };
}

/**
 * https, or http on localhost / 127.0.0.1 (any port, for native clients), no
 * fragment and no userinfo.
 * @param {unknown} uri
 * @returns {boolean}
 */
export function isAllowedRedirectUri(uri) {
  if (typeof uri !== 'string' || uri.length > 2000) return false;
  try {
    const url = new URL(uri);
    if (url.hash || url.username || url.password) return false;
    if (url.protocol === 'https:') return true;
    return (
      url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

async function assertPublicHost(hostname, resolve) {
  const addresses = await resolve(hostname, { all: true });
  if (addresses.length === 0 || addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new Error('CIMD host resolves to a private address');
  }
}

/** @param {string} address @returns {boolean} true for loopback, private, link-local and unparseable addresses */
export function isPrivateAddress(address) {
  if (address.includes(':')) {
    const lower = address.toLowerCase();
    return (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      /^fe[89ab]/.test(lower) ||
      lower.startsWith('::ffff:')
    );
  }
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    return true;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

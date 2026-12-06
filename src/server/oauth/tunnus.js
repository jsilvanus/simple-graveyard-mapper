// Tunnus OAuth 2.1 JWT verification and anonymous grant mapping for MCP.
// Tokens are RS256 JWTs issued by Tunnus (including anonymous login tokens with
// sub "anon:<uuid>", anonymous: true, amr: ["anonymous"]). No PII or raw sub
// is persisted in Sigma's database.
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { MCP_SCOPE } from '../mcp/terms.js';

/**
 * @param {string} segment
 * @returns {any}
 */
function decodeJsonSegment(segment) {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
}

/**
 * @param {unknown} scope
 * @param {string} requiredScope
 */
function hasScope(scope, requiredScope) {
  if (typeof scope !== 'string') return false;
  return scope.split(/\s+/).includes(requiredScope);
}

/**
 * @param {unknown} aud
 * @param {string} expected
 */
function matchesAudience(aud, expected) {
  if (typeof aud === 'string') return aud === expected;
  if (Array.isArray(aud)) return aud.includes(expected);
  return false;
}

/**
 * @param {any[]} keys
 * @param {unknown} kid
 */
function findJwk(keys, kid) {
  if (!Array.isArray(keys)) return undefined;
  if (typeof kid === 'string' && kid) {
    return keys.find((k) => k && k.kid === kid && k.kty === 'RSA');
  }
  return keys.find((k) => k && k.kty === 'RSA');
}

/**
 * Deterministic UUID derived from (clientId, sub) so Tunnus subjects map
 * stably to mcp_grants rows (for rate limits, tenant blocks, usage, and
 * admin revocation) without storing the subject identifier.
 *
 * @param {string} clientId
 * @param {string} sub
 * @returns {string}
 */
export function tunnusGrantId(clientId, sub) {
  const bytes = createHash('sha256')
    .update(`tunnus-grant:${clientId}\0${sub}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = Buffer.from(bytes).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/**
 * Verify an RS256 OAuth JWT access token issued by Tunnus for the MCP resource.
 *
 * @param {{
 *   token: string,
 *   issuer: string,
 *   audience: string,
 *   getJwks: (forceRefresh?: boolean) => Promise<{ keys: any[] }>,
 *   now?: () => number,
 * }} opts
 * @returns {Promise<
 *   | { ok: true, sub: string, clientId: string, anonymous: boolean, claims: Record<string, any> }
 *   | { ok: false, reason: string }
 * >}
 */
export async function verifyTunnusJwt({
  token,
  issuer,
  audience,
  getJwks,
  now = () => Math.floor(Date.now() / 1000),
}) {
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => !p)) return { ok: false, reason: 'malformed' };

  let header;
  let claims;
  try {
    header = decodeJsonSegment(parts[0]);
    claims = decodeJsonSegment(parts[1]);
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (!header || typeof header !== 'object' || header.alg !== 'RS256') {
    return { ok: false, reason: 'unsupported_alg' };
  }
  if (!claims || typeof claims !== 'object') return { ok: false, reason: 'malformed' };

  let jwks;
  try {
    jwks = await getJwks(false);
  } catch {
    return { ok: false, reason: 'jwks_unavailable' };
  }
  let jwk = findJwk(jwks?.keys, header.kid);
  if (!jwk) {
    try {
      jwks = await getJwks(true);
    } catch {
      return { ok: false, reason: 'jwks_unavailable' };
    }
    jwk = findJwk(jwks?.keys, header.kid);
  }
  if (!jwk) return { ok: false, reason: 'unknown_key' };

  try {
    const key = createPublicKey({ key: jwk, format: 'jwk' });
    const sig = Buffer.from(parts[2], 'base64url');
    const valid = cryptoVerify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, sig);
    if (!valid) return { ok: false, reason: 'bad_signature' };
  } catch {
    return { ok: false, reason: 'bad_signature' };
  }

  const ts = now();
  if (typeof claims.exp !== 'number' || claims.exp <= ts) {
    return { ok: false, reason: 'expired' };
  }
  if (typeof claims.nbf === 'number' && claims.nbf > ts) {
    return { ok: false, reason: 'not_active' };
  }
  if (claims.iss !== issuer) return { ok: false, reason: 'bad_issuer' };
  if (!matchesAudience(claims.aud, audience)) return { ok: false, reason: 'bad_audience' };
  if (!hasScope(claims.scope, MCP_SCOPE)) return { ok: false, reason: 'missing_scope' };
  if (typeof claims.sub !== 'string' || !claims.sub) return { ok: false, reason: 'missing_sub' };
  if (typeof claims.client_id !== 'string' || !claims.client_id) {
    return { ok: false, reason: 'missing_client_id' };
  }

  const amr = Array.isArray(claims.amr) ? claims.amr : [];
  const anonymous =
    claims.anonymous === true || claims.sub.startsWith('anon:') || amr.includes('anonymous');

  return {
    ok: true,
    sub: claims.sub,
    clientId: claims.client_id,
    anonymous,
    claims,
  };
}

/**
 * Discover jwks_uri from the Tunnus issuer and fetch the JWKS.
 *
 * @param {string} issuer
 * @param {typeof globalThis.fetch} fetchImpl
 * @returns {Promise<{ keys: any[] }>}
 */
async function discoverAndFetchJwks(issuer, fetchImpl) {
  let jwksUri;
  for (const path of [
    '/.well-known/openid-configuration',
    '/.well-known/oauth-authorization-server',
  ]) {
    try {
      const res = await fetchImpl(`${issuer}${path}`, {
        headers: { accept: 'application/json' },
      });
      if (res.ok) {
        const meta = await res.json();
        if (typeof meta?.jwks_uri === 'string' && meta.jwks_uri) {
          jwksUri = meta.jwks_uri;
          break;
        }
      }
    } catch {
      // Try next discovery path or fallback.
    }
  }
  jwksUri ??= `${issuer}/jwks`;
  const jwksRes = await fetchImpl(jwksUri, { headers: { accept: 'application/json' } });
  if (!jwksRes.ok) throw new Error(`JWKS fetch failed: ${jwksRes.status}`);
  return jwksRes.json();
}

/**
 * Create a caching JWKS-backed JWT verifier for the Tunnus-protected MCP resource.
 *
 * @param {{
 *   issuer: string,
 *   audience: string,
 *   fetchImpl?: typeof globalThis.fetch,
 *   fetchJwks?: () => Promise<{ keys: any[] }>,
 *   cacheMs?: number,
 * }} opts
 */
export function createTunnusJwtVerifier({
  issuer,
  audience,
  fetchImpl = fetch,
  fetchJwks,
  cacheMs = 60_000,
}) {
  /** @type {{ keys: any[] } | undefined} */
  let cached;
  let fetchedAt = 0;

  /** @param {boolean} [forceRefresh] */
  async function getJwks(forceRefresh = false) {
    if (!forceRefresh && cached && Date.now() - fetchedAt < cacheMs) return cached;
    cached = fetchJwks ? await fetchJwks() : await discoverAndFetchJwks(issuer, fetchImpl);
    fetchedAt = Date.now();
    return cached;
  }

  return (/** @type {string} */ token) => verifyTunnusJwt({ token, issuer, audience, getJwks });
}

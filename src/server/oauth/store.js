// Database access of the OAuth server. These tables hold no tenant data and
// are read and written without tenant context (see migrations/009_mcp.sql).
import { hashToken, randomToken } from './crypto.js';
import { isCimdClientId } from './cimd.js';
import { tunnusGrantId } from './tunnus.js';
import {
  ACCESS_TOKEN_TTL_S,
  MCP_SCOPE,
  MCP_TERMS_VERSION,
  REFRESH_TOKEN_TTL_S,
} from '../mcp/terms.js';

/**
 * @param {import('pg').Pool} pool
 * @param {{ client_id: string, client_name: string, redirect_uris: string[], kind: 'dcr' | 'cimd' }} client
 */
export async function upsertClient(pool, client) {
  await pool.query(
    `INSERT INTO mcp_clients (client_id, client_name, redirect_uris, kind)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (client_id) DO UPDATE
       SET client_name = EXCLUDED.client_name, redirect_uris = EXCLUDED.redirect_uris,
           updated_at = now()
     WHERE mcp_clients.kind = EXCLUDED.kind`,
    [client.client_id, client.client_name, client.redirect_uris, client.kind],
  );
}

/**
 * @param {import('pg').Pool} pool
 * @param {string} clientId
 * @returns {Promise<{ client_id: string, client_name: string, redirect_uris: string[], kind: string } | null>}
 */
export async function findClient(pool, clientId) {
  const { rows } = await pool.query(
    'SELECT client_id, client_name, redirect_uris, kind FROM mcp_clients WHERE client_id = $1',
    [clientId],
  );
  return rows[0] ?? null;
}

/** @param {import('pg').Pool} pool @param {{ client_id: string, client_name: string, redirect_uris: string[] }} client */
export async function insertDcrClient(pool, client) {
  await pool.query(
    `INSERT INTO mcp_clients (client_id, client_name, redirect_uris, kind) VALUES ($1, $2, $3, 'dcr')`,
    [client.client_id, client.client_name, client.redirect_uris],
  );
}

/** @returns {Promise<string>} the grant id */
export async function createGrant(pool, { clientId, termsVersion }) {
  const { rows } = await pool.query(
    'INSERT INTO mcp_grants (client_id, terms_version) VALUES ($1, $2) RETURNING id',
    [clientId, termsVersion],
  );
  return rows[0].id;
}

/**
 * Stores a single-use authorization code (hashed) for a grant.
 * @param {import('pg').Pool} pool
 * @param {{ code: string, grantId: string, clientId: string, redirectUri: string, codeChallenge: string, ttlMs: number }} input
 */
export async function saveAuthCode(pool, input) {
  await pool.query(
    `INSERT INTO mcp_auth_codes (code_hash, grant_id, client_id, redirect_uri, code_challenge, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + ($6::text || ' milliseconds')::interval)`,
    [
      hashToken(input.code),
      input.grantId,
      input.clientId,
      input.redirectUri,
      input.codeChallenge,
      String(input.ttlMs),
    ],
  );
}

/**
 * Takes an authorization code: it is deleted in the same statement, so it can
 * be used only once, and an expired one is never returned.
 * @returns {Promise<{ grant_id: string, client_id: string, redirect_uri: string, code_challenge: string } | null>}
 */
export async function consumeAuthCode(pool, code) {
  const { rows } = await pool.query(
    `DELETE FROM mcp_auth_codes
      WHERE code_hash = $1 AND expires_at > now()
      RETURNING grant_id, client_id, redirect_uri, code_challenge`,
    [hashToken(code)],
  );
  return rows[0] ?? null;
}

/**
 * Issues an access and a refresh token for a live grant.
 * @returns {Promise<{ access_token: string, refresh_token: string, expires_in: number, scope: string }>}
 */
export async function issueTokens(pool, grantId) {
  const access = randomToken();
  const refresh = randomToken();
  await pool.query(
    `INSERT INTO mcp_tokens (token_hash, grant_id, kind, expires_at) VALUES
       ($1, $2, 'access', now() + ($3::text || ' seconds')::interval),
       ($4, $2, 'refresh', now() + ($5::text || ' seconds')::interval)`,
    [
      hashToken(access),
      grantId,
      String(ACCESS_TOKEN_TTL_S),
      hashToken(refresh),
      String(REFRESH_TOKEN_TTL_S),
    ],
  );
  await pool.query('UPDATE mcp_grants SET last_used_at = now() WHERE id = $1', [grantId]);
  return {
    access_token: access,
    refresh_token: refresh,
    expires_in: ACCESS_TOKEN_TTL_S,
    scope: MCP_SCOPE,
  };
}

/**
 * The live access token behind a bearer value: not expired and its grant not revoked.
 * @returns {Promise<{ grant_id: string, client_id: string } | null>}
 */
export async function findAccessToken(pool, token) {
  const { rows } = await pool.query(
    `SELECT t.grant_id, g.client_id
       FROM mcp_tokens t
       JOIN mcp_grants g ON g.id = t.grant_id
      WHERE t.token_hash = $1 AND t.kind = 'access'
        AND t.expires_at > now() AND g.revoked_at IS NULL`,
    [hashToken(token)],
  );
  return rows[0] ?? null;
}

/**
 * Refresh-token rotation. The old token is marked rotated in one atomic
 * update. Presenting a token that was already rotated is reuse: the whole
 * grant is revoked. Returns the grant to issue new tokens for, or null.
 * @returns {Promise<{ grant_id: string, client_id: string } | null>}
 */
export async function rotateRefreshToken(pool, token, clientId) {
  const hash = hashToken(token);
  const { rows } = await pool.query(
    `SELECT t.grant_id, t.rotated_at, t.expires_at, g.client_id, g.revoked_at
       FROM mcp_tokens t JOIN mcp_grants g ON g.id = t.grant_id
      WHERE t.token_hash = $1 AND t.kind = 'refresh'`,
    [hash],
  );
  const row = rows[0];
  if (!row || row.revoked_at || row.expires_at <= new Date()) return null;
  if (clientId !== undefined && clientId !== row.client_id) return null;
  if (row.rotated_at) {
    await revokeGrant(pool, row.grant_id);
    return null;
  }
  const marked = await pool.query(
    'UPDATE mcp_tokens SET rotated_at = now() WHERE token_hash = $1 AND rotated_at IS NULL',
    [hash],
  );
  if (marked.rowCount === 0) {
    await revokeGrant(pool, row.grant_id);
    return null;
  }
  return { grant_id: row.grant_id, client_id: row.client_id };
}

/**
 * Revokes a grant: all its tokens stop working at once.
 * @param {import('pg').Pool} pool
 * @param {string} grantId
 */
export async function revokeGrant(pool, grantId) {
  await pool.query('UPDATE mcp_grants SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1', [
    grantId,
  ]);
  await pool.query('DELETE FROM mcp_tokens WHERE grant_id = $1', [grantId]);
}

/** @param {import('pg').Pool} pool @param {string} token a bearer or refresh token, revoked with its grant */
export async function revokeByToken(pool, token) {
  const { rows } = await pool.query('SELECT grant_id FROM mcp_tokens WHERE token_hash = $1', [
    hashToken(token),
  ]);
  if (rows[0]) await revokeGrant(pool, rows[0].grant_id);
}

/** Removes expired codes and tokens (called from the daily retention job). */
export async function deleteExpiredOAuthRows(pool) {
  const codes = await pool.query('DELETE FROM mcp_auth_codes WHERE expires_at <= now()');
  const tokens = await pool.query('DELETE FROM mcp_tokens WHERE expires_at <= now()');
  return { codes: codes.rowCount ?? 0, tokens: tokens.rowCount ?? 0 };
}

/**
 * Resolves (or lazily registers) the mcp_clients and mcp_grants row for a
 * verified Tunnus JWT without persisting the subject identifier. Returns null
 * if the grant was revoked by a platform admin.
 *
 * @param {import('pg').Pool} pool
 * @param {{ issuer: string, clientId: string, sub: string, termsVersion?: string }} input
 * @returns {Promise<{ grant_id: string, client_id: string } | null>}
 */
export async function resolveTunnusGrant(
  pool,
  { issuer, clientId, sub, termsVersion = MCP_TERMS_VERSION },
) {
  const boundedClientId = clientId.slice(0, 2000);
  const clientName = boundedClientId.slice(0, 200);
  const kind = isCimdClientId(boundedClientId) ? 'cimd' : 'dcr';
  const grantId = tunnusGrantId(boundedClientId, sub);

  await pool.query(
    `INSERT INTO mcp_clients (client_id, client_name, redirect_uris, kind)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (client_id) DO NOTHING`,
    [boundedClientId, clientName, [issuer || 'https://tunnus.invalid'], kind],
  );
  const { rows } = await pool.query(
    `INSERT INTO mcp_grants (id, client_id, terms_version, last_used_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (id) DO UPDATE SET last_used_at = now()
     RETURNING id AS grant_id, client_id, revoked_at`,
    [grantId, boundedClientId, termsVersion],
  );
  const row = rows[0];
  if (!row || row.revoked_at) return null;
  return { grant_id: row.grant_id, client_id: row.client_id };
}

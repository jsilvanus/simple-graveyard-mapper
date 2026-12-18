import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Session cookie name. */
export const SESSION_COOKIE = 'sigma_sid';
export const IDLE_TIMEOUT_MS = 8 * 60 * 60 * 1000;
export const ABSOLUTE_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/** @returns {string} a new random session id (32 bytes, base64url) */
export function newSessionId() {
  return randomBytes(32).toString('base64url');
}

/** @param {string} id @returns {string} SHA-256 hex, the only form stored in the database */
export function hashSessionId(id) {
  return createHash('sha256').update(id).digest('hex');
}

/**
 * HMAC over a value, keyed by SESSION_SECRET and a purpose label so the same
 * secret cannot be used to forge a value for another purpose.
 *
 * @param {string} secret
 * @param {string} purpose
 * @param {string} value
 * @returns {string} base64url
 */
export function signValue(secret, purpose, value) {
  return createHmac('sha256', secret).update(`${purpose}:${value}`).digest('base64url');
}

/**
 * @param {string} secret
 * @param {string} raw cookie value produced by sealValue
 * @param {string} purpose
 * @returns {string | null} the value when the signature is valid
 */
export function openValue(secret, purpose, raw) {
  if (typeof raw !== 'string') return null;
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return null;
  const value = raw.slice(0, dot);
  const given = Buffer.from(raw.slice(dot + 1));
  const expected = Buffer.from(signValue(secret, purpose, value));
  if (given.length !== expected.length) return null;
  return timingSafeEqual(given, expected) ? value : null;
}

/**
 * @param {string} secret
 * @param {string} purpose
 * @param {string} value
 * @returns {string} `value.signature`
 */
export function sealValue(secret, purpose, value) {
  return `${value}.${signValue(secret, purpose, value)}`;
}

/**
 * @param {string | undefined} header the Cookie request header
 * @returns {Record<string, string>}
 */
export function parseCookies(header) {
  /** @type {Record<string, string>} */
  const out = {};
  if (typeof header !== 'string' || header.length === 0) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (name in out) continue;
    const value = part.slice(eq + 1).trim();
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

/**
 * Cookie path: the path part of BASE_URL, so the app works under a prefix.
 *
 * @param {string} baseUrl
 * @returns {string}
 */
export function cookiePath(baseUrl) {
  const pathname = new URL(baseUrl).pathname.replace(/\/+$/, '');
  return pathname === '' ? '/' : pathname;
}

/**
 * Common cookie options for every auth cookie.
 *
 * @param {{ baseUrl: string, isProduction: boolean }} config
 * @returns {import('express').CookieOptions}
 */
export function cookieOptions(config) {
  return {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: 'lax',
    path: cookiePath(config.baseUrl),
  };
}

/**
 * Creates a session row. The id stays in the cookie; only its hash is stored.
 *
 * @param {import('pg').Pool} pool
 * @param {{
 *   userSub: string,
 *   userName: string,
 *   authMethod: 'oidc' | 'local' | 'dev',
 *   platformAdmin: boolean,
 *   groupRights: Record<string, string[]>,
 *   graveyardGroupRights?: Record<string, Record<string, string[]>>,
 *   idToken?: string | null,
 *   pictureUrl?: string | null,
 *   now?: Date,
 * }} input
 * @returns {Promise<{ id: string, expiresAt: Date }>}
 */
export async function createSession(pool, input) {
  const now = input.now ?? new Date();
  const id = newSessionId();
  const expiresAt = new Date(now.getTime() + ABSOLUTE_TIMEOUT_MS);
  await pool.query(
    `INSERT INTO sessions
       (id_hash, user_sub, user_name, auth_method, platform_admin, group_rights,
        graveyard_group_rights, id_token, user_picture_url, created_at, last_seen_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, $11)`,
    [
      hashSessionId(id),
      input.userSub,
      input.userName,
      input.authMethod,
      input.platformAdmin,
      JSON.stringify(input.groupRights),
      JSON.stringify(input.graveyardGroupRights ?? {}),
      input.idToken ?? null,
      input.pictureUrl ?? null,
      now,
      expiresAt,
    ],
  );
  return { id, expiresAt };
}

/**
 * Deletes a session by its raw id (logout).
 *
 * @param {import('pg').Pool} pool
 * @param {string} id
 */
export async function destroySession(pool, id) {
  await pool.query('DELETE FROM sessions WHERE id_hash = $1', [hashSessionId(id)]);
}

/**
 * Deletes session rows whose absolute timeout expired or which have exceeded
 * the idle timeout. The edit log and archive keep only the stable user_sub
 * pseudonym; display name and profile data are removed with the session.
 * @param {import('pg').Pool} pool
 * @param {{ now?: Date }} [options]
 * @returns {Promise<number>}
 */
export async function deleteExpiredSessions(pool, { now = new Date() } = {}) {
  const idleCutoff = new Date(now.getTime() - IDLE_TIMEOUT_MS);
  const { rowCount } = await pool.query(
    `DELETE FROM sessions
      WHERE expires_at <= $1
         OR last_seen_at <= $2`,
    [now, idleCutoff],
  );
  return rowCount ?? 0;
}

/**
 * Loads the signed-in user for a request. Expired (absolute or idle) sessions
 * are not returned. The session is touched at most every five minutes.
 *
 * @param {import('pg').Pool} pool
 * @param {string} secret SESSION_SECRET
 * @param {string | undefined} cookieHeader
 * @returns {Promise<{ user: SessionUser, id: string } | null>}
 */
export async function loadSession(pool, secret, cookieHeader) {
  const raw = parseCookies(cookieHeader)[SESSION_COOKIE];
  const id = openValue(secret, 'session', raw ?? '');
  if (!id) return null;
  const idHash = hashSessionId(id);
  const { rows } = await pool.query(
    `SELECT user_sub, user_name, auth_method, platform_admin, group_rights,
            graveyard_group_rights, id_token, user_picture_url, last_seen_at
       FROM sessions
      WHERE id_hash = $1
        AND expires_at > now()
        AND last_seen_at > now() - make_interval(secs => $2)`,
    [idHash, IDLE_TIMEOUT_MS / 1000],
  );
  const row = rows[0];
  if (!row) {
    await pool.query('DELETE FROM sessions WHERE id_hash = $1', [idHash]);
    return null;
  }
  if (Date.now() - new Date(row.last_seen_at).getTime() > TOUCH_INTERVAL_MS) {
    await pool.query('UPDATE sessions SET last_seen_at = now() WHERE id_hash = $1', [
      hashSessionId(id),
    ]);
  }
  return {
    id,
    user: {
      sub: row.user_sub,
      name: row.user_name,
      authMethod: row.auth_method,
      platformAdmin: row.platform_admin,
      groupRights: row.group_rights ?? {},
      graveyardGroupRights: row.graveyard_group_rights ?? {},
      idToken: row.id_token ?? null,
      pictureUrl: row.user_picture_url ?? null,
    },
  };
}

/**
 * @typedef {{
 *   sub: string,
 *   name: string,
 *   authMethod: 'oidc' | 'local' | 'dev',
 *   platformAdmin: boolean,
 *   groupRights: Record<string, string[]>,
 *   graveyardGroupRights: Record<string, Record<string, string[]>>,
 *   idToken: string | null,
 *   pictureUrl: string | null,
 * }} SessionUser
 */

/**
 * Express middleware: sets req.user (or null) from the session cookie.
 *
 * @param {{ config: { sessionSecret: string }, pool: import('pg').Pool }} deps
 * @returns {import('express').RequestHandler}
 */
export function sessionMiddleware({ config, pool }) {
  return async function session(req, _res, next) {
    req.user = null;
    if (!req.headers.cookie || !req.headers.cookie.includes(SESSION_COOKIE)) return next();
    try {
      const found = await loadSession(pool, config.sessionSecret, req.headers.cookie);
      req.user = found ? found.user : null;
      req.sessionId = found ? found.id : null;
      next();
    } catch (err) {
      next(err);
    }
  };
}

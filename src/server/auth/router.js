import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { HttpError } from '../middleware/errors.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { requireSameOrigin } from './middleware.js';
import { createLoginGuard, verifyPassword } from './local.js';
import { createOidcClient } from './oidc.js';
import { isPlatformAdmin, parseGraveyardGroupRights, parseGroupRights } from './rights.js';
import {
  ABSOLUTE_TIMEOUT_MS,
  cookieOptions,
  createSession,
  destroySession,
  openValue,
  parseCookies,
  sealValue,
  SESSION_COOKIE,
} from './session.js';

export const LOCAL_ADMIN_SUB = 'local:break-glass';
const OIDC_COOKIE = 'sigma_oidc';
const OIDC_TRANSACTION_MS = 10 * 60 * 1000;

/** Sign-in attempts per IP per minute on the routes that take a password or a callback. */
export const LOGIN_RATE_LIMIT = { capacity: 30, windowMs: 60_000 };

export const DEV_USERS_PATH = fileURLToPath(
  new URL('../../../test/fixtures/auth/dev-users.json', import.meta.url),
);

/**
 * @typedef {{ id: string, name: string, groups?: string[], platformAdmin?: boolean }} DevUser
 */

/**
 * Loads the fixed dev users (AUTH_MODE=dev only).
 *
 * @param {string} [path]
 * @returns {DevUser[]}
 */
export function loadDevUsers(path = DEV_USERS_PATH) {
  const users = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(users)) throw new TypeError('dev users file must contain an array');
  for (const user of users) {
    if (typeof user?.id !== 'string' || typeof user?.name !== 'string') {
      throw new TypeError('each dev user needs a string id and name');
    }
  }
  return users;
}

/**
 * Auth routes, mounted at /auth. Which routes exist depends on AUTH_MODE:
 * oidc/both: /login, /callback; local/both: /local; dev: /dev; always: /logout.
 *
 * @param {{
 *   config: ReturnType<typeof import('../config.js').loadConfig>,
 *   pool: import('pg').Pool,
 *   logger: import('pino').Logger,
 *   oidc?: ReturnType<typeof createOidcClient>,
 *   guard?: ReturnType<typeof createLoginGuard>,
 *   devUsers?: DevUser[],
 * }} deps
 * @returns {import('express').Router}
 */
export function createAuthRouter({
  config,
  pool,
  logger,
  oidc,
  guard = createLoginGuard(),
  devUsers,
}) {
  const router = Router();
  const mode = config.auth.mode;
  const usesOidc = mode === 'oidc' || mode === 'both';
  const client = usesOidc ? (oidc ?? createOidcClient({ config })) : null;
  const sameOrigin = requireSameOrigin(config.baseUrl);
  const home = `${config.baseUrl}/`;
  const adminHome = `${config.baseUrl}/admin/`;
  const { groupPrefix, platformAdminGroup } = config.auth.oidc;
  const loginLimit = rateLimit(LOGIN_RATE_LIMIT);

  /** @param {import('express').Response} res @param {string} id */
  function startSession(res, id) {
    res.cookie(SESSION_COOKIE, sealValue(config.sessionSecret, 'session', id), {
      ...cookieOptions(config),
      maxAge: ABSOLUTE_TIMEOUT_MS,
    });
  }

  if (usesOidc) {
    router.get('/login', loginLimit, async (_req, res, next) => {
      try {
        const { url, transaction } = await client.beginLogin();
        const payload = Buffer.from(
          JSON.stringify({ ...transaction, exp: Date.now() + OIDC_TRANSACTION_MS }),
        ).toString('base64url');
        res.cookie(OIDC_COOKIE, sealValue(config.sessionSecret, 'oidc', payload), {
          ...cookieOptions(config),
          maxAge: OIDC_TRANSACTION_MS,
        });
        res.redirect(302, url);
      } catch (err) {
        logger.error({ err: err?.message }, 'oidc login could not start');
        next(new HttpError(503, 'Sign-in is unavailable', { expose: true }));
      }
    });

    router.get('/callback', loginLimit, async (req, res, next) => {
      res.clearCookie(OIDC_COOKIE, cookieOptions(config));
      try {
        const sealed = openValue(
          config.sessionSecret,
          'oidc',
          parseCookies(req.headers.cookie)[OIDC_COOKIE] ?? '',
        );
        const transaction = sealed ? parseTransaction(sealed) : null;
        if (!transaction) throw new HttpError(400, 'Sign-in expired, please try again');
        if (typeof req.query.error === 'string') throw new HttpError(401, 'Sign-in was refused');

        const result = await client.completeLogin({
          currentUrl: new URL(`http://sigma.invalid${req.originalUrl}`),
          transaction,
        });
        const session = await createSession(pool, {
          userSub: result.sub,
          userName: result.name,
          authMethod: 'oidc',
          platformAdmin: isPlatformAdmin(result.groups, platformAdminGroup),
          groupRights: parseGroupRights(result.groups, groupPrefix),
          graveyardGroupRights: parseGraveyardGroupRights(result.groups, groupPrefix),
          idToken: result.idToken,
          pictureUrl: result.pictureUrl,
        });
        startSession(res, session.id);
        res.redirect(302, adminHome);
      } catch (err) {
        if (err instanceof HttpError) return next(err);
        logger.warn({ err: err?.message }, 'oidc callback failed');
        next(new HttpError(401, 'Sign-in failed'));
      }
    });
  }

  if (mode === 'local' || mode === 'both') {
    router.post('/local', loginLimit, sameOrigin, async (req, res, next) => {
      const key = req.ip ?? 'unknown';
      try {
        const state = guard.check(key);
        if (state.locked) {
          res.set('Retry-After', String(state.retryAfterSeconds));
          throw new HttpError(429, 'Too many failed attempts, try again later');
        }
        if (!verifyPassword(req.body?.password, config.auth.adminPassword)) {
          guard.fail(key);
          throw new HttpError(401, 'Invalid password');
        }
        guard.succeed(key);
        const session = await createSession(pool, {
          userSub: LOCAL_ADMIN_SUB,
          userName: 'Break-glass administrator',
          authMethod: 'local',
          platformAdmin: true,
          groupRights: {},
        });
        startSession(res, session.id);
        res.json({
          user: { sub: LOCAL_ADMIN_SUB, name: 'Break-glass administrator' },
          platformAdmin: true,
        });
      } catch (err) {
        next(err);
      }
    });
  }

  if (mode === 'dev') {
    const users = devUsers ?? loadDevUsers();
    router.get('/dev', async (req, res, next) => {
      try {
        const id = typeof req.query.user === 'string' ? req.query.user : '';
        const user = users.find((candidate) => candidate.id === id);
        if (!user) throw new HttpError(404, 'Unknown dev user');
        const groups = user.groups ?? [];
        const session = await createSession(pool, {
          userSub: `dev:${user.id}`,
          userName: user.name,
          authMethod: 'dev',
          platformAdmin: user.platformAdmin === true || isPlatformAdmin(groups, platformAdminGroup),
          groupRights: parseGroupRights(groups, groupPrefix),
          graveyardGroupRights: parseGraveyardGroupRights(groups, groupPrefix),
        });
        startSession(res, session.id);
        res.redirect(302, adminHome);
      } catch (err) {
        next(err);
      }
    });
  }

  router.post('/logout', sameOrigin, async (req, res, next) => {
    try {
      let target = home;
      if (req.sessionId) {
        const idToken = req.user?.idToken ?? null;
        const authMethod = req.user?.authMethod;
        await destroySession(pool, req.sessionId);
        if (authMethod === 'oidc' && client) {
          target = (await client.endSessionUrl({ idToken })) ?? home;
        }
      }
      res.clearCookie(SESSION_COOKIE, cookieOptions(config));
      res.redirect(303, target);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

/**
 * @param {string} sealed the verified payload of the OIDC transaction cookie
 * @returns {{ state: string, nonce: string, verifier: string } | null}
 */
function parseTransaction(sealed) {
  try {
    const parsed = JSON.parse(Buffer.from(sealed, 'base64url').toString('utf8'));
    if (
      typeof parsed?.state !== 'string' ||
      typeof parsed?.nonce !== 'string' ||
      typeof parsed?.verifier !== 'string' ||
      typeof parsed?.exp !== 'number' ||
      parsed.exp < Date.now()
    ) {
      return null;
    }
    return { state: parsed.state, nonce: parsed.nonce, verifier: parsed.verifier };
  } catch {
    return null;
  }
}

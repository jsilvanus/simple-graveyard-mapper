import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import { rateLimit } from '../middleware/rateLimit.js';
import { basePath } from '../tdm/notice.js';
import { createLoginGuard, verifyPassword } from './local.js';
import { requireSameOrigin } from './middleware.js';
import { cookieOptions, openValue, parseCookies, sealValue } from './session.js';
import { DEFAULT_LANG, t } from '../../web/shared/i18n/index.js';
import { requestLang } from '../i18n/request.js';

export const APP_GATE_COOKIE = 'sigma_app_gate';
export const TENANT_GATE_COOKIE_PREFIX = 'sigma_tgate_';
export const TENANT_GATE_TOKEN_HEADER = 'x-sigma-gate-token';
export const GATE_TTL_MS = 24 * 60 * 60 * 1000;
export const GATE_RATE_LIMIT = { capacity: 30, windowMs: 60_000 };

const SCRYPT_KEYLEN = 32;

/**
 * Hashes a tenant public gate password with scrypt and a random 16-byte salt.
 *
 * @param {string} password
 * @returns {string}
 */
export function hashGatePassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

/**
 * Verifies a candidate password against a stored `scrypt:<salt>:<hash>` string.
 *
 * @param {unknown} given
 * @param {string | null | undefined} storedHash
 * @returns {boolean}
 */
export function verifyGatePassword(given, storedHash) {
  if (typeof given !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  if (!salt || !hex) return false;
  try {
    const expected = Buffer.from(hex, 'hex');
    const actual = scryptSync(given, salt, expected.length);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/**
 * Short hash prefix of a secret/hash so changing the password invalidates
 * previously issued gate cookies and tokens.
 *
 * @param {string} value
 * @returns {string}
 */
export function gateVersion(value) {
  return createHash('sha256').update(value).digest('base64url').slice(0, 12);
}

/**
 * @param {string} secret
 * @param {string} purpose
 * @param {string} version
 * @param {number} [now]
 * @returns {string}
 */
export function sealGateToken(secret, purpose, version, now = Date.now()) {
  const exp = now + GATE_TTL_MS;
  return sealValue(secret, purpose, `${version}.${exp}`);
}

/**
 * @param {string} secret
 * @param {string} purpose
 * @param {string} expectedVersion
 * @param {unknown} raw
 * @param {number} [now]
 * @returns {boolean}
 */
export function verifyGateToken(secret, purpose, expectedVersion, raw, now = Date.now()) {
  if (typeof raw !== 'string' || raw.length === 0) return false;
  const payload = openValue(secret, purpose, raw);
  if (!payload) return false;
  const dot = payload.lastIndexOf('.');
  if (dot <= 0) return false;
  const version = payload.slice(0, dot);
  const exp = Number(payload.slice(dot + 1));
  if (!Number.isFinite(exp) || exp <= now) return false;
  const a = Buffer.from(version);
  const b = Buffer.from(expectedVersion);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** @param {string} tenantSlug */
export function tenantGateCookieName(tenantSlug) {
  return `${TENANT_GATE_COOKIE_PREFIX}${tenantSlug}`;
}

/**
 * @param {import('express').Request} req
 * @param {{ secret: string, tenantSlug: string, passwordHash: string }} opts
 * @returns {boolean}
 */
export function isTenantGateUnlocked(req, { secret, tenantSlug, passwordHash }) {
  const version = gateVersion(passwordHash);
  const cookies = parseCookies(req.headers.cookie);
  const cookieRaw = cookies[tenantGateCookieName(tenantSlug)];
  if (verifyGateToken(secret, `tenant-gate:${tenantSlug}`, version, cookieRaw)) {
    return true;
  }
  const headerRaw = req.get(TENANT_GATE_TOKEN_HEADER);
  if (verifyGateToken(secret, `tenant-gate-token:${tenantSlug}`, version, headerRaw)) {
    return true;
  }
  const queryRaw = typeof req.query?.gate_token === 'string' ? req.query.gate_token : undefined;
  if (queryRaw && verifyGateToken(secret, `tenant-gate-token:${tenantSlug}`, version, queryRaw)) {
    return true;
  }
  return false;
}

/**
 * @param {import('express').Request} req
 * @param {{ baseUrl?: string, tenantPublicBaseUrl?: string | null }} opts
 * @returns {boolean}
 */
export function isCrossOriginRequest(req, { baseUrl, tenantPublicBaseUrl } = {}) {
  const origin = req.get('Origin');
  if (typeof origin !== 'string' || origin.length === 0) return false;
  try {
    if (baseUrl && origin === new URL(baseUrl).origin) return false;
    if (tenantPublicBaseUrl && origin === new URL(tenantPublicBaseUrl).origin) return false;
    const host = req.get('host');
    if (host && new URL(origin).host === host) return false;
    return true;
  } catch {
    return true;
  }
}

/**
 * Enforces a tenant's public gate (embed policy + password gate) on API routes.
 * Returns `{ ok: true, gated, allowEmbed }` or sends 401/403 and returns `{ ok: false }`.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {{ pool: import('pg').Pool, secret?: string, baseUrl?: string, tenant: string }} opts
 * @returns {Promise<{ ok: boolean, gated?: boolean, allowEmbed?: boolean }>}
 */
export async function checkTenantPublicAccess(req, res, { pool, secret, baseUrl, tenant }) {
  const gate = await loadTenantGate(pool, tenant);
  if (!gate) return { ok: true, gated: false, allowEmbed: true };
  if (!gate.allowEmbed && isCrossOriginRequest(req, { baseUrl })) {
    res.set('Cache-Control', 'no-store');
    res.status(403).json({ error: 'Embeds are disabled for this tenant', embedDisabled: true });
    return { ok: false };
  }
  if (gate.passwordHash && secret) {
    if (
      !isTenantGateUnlocked(req, { secret, tenantSlug: tenant, passwordHash: gate.passwordHash })
    ) {
      res.set('Cache-Control', 'no-store');
      res.status(401).json({ error: 'Gate password required', gateRequired: true, tenant });
      return { ok: false };
    }
  }
  return { ok: true, gated: Boolean(gate.passwordHash), allowEmbed: gate.allowEmbed };
}

/**
 * Loads a tenant's public gate settings via SECURITY DEFINER function.
 *
 * @param {import('pg').Pool} pool
 * @param {string} tenantSlug
 * @returns {Promise<{
 *   tenantId: string,
 *   tenantSlug: string,
 *   tenantName: string,
 *   passwordHash: string | null,
 *   allowEmbed: boolean,
 * } | null>}
 */
export async function loadTenantGate(pool, tenantSlug) {
  const { rows } = await pool.query('SELECT * FROM tenant_public_gate($1)', [tenantSlug]);
  const row = rows[0];
  if (!row) return null;
  return {
    tenantId: row.tenant_id,
    tenantSlug: row.tenant_slug,
    tenantName: row.tenant_name,
    passwordHash: row.public_gate_password_hash ?? null,
    allowEmbed: row.public_gate_allow_embed !== false,
  };
}

/**
 * Ensures redirect target is a safe local path (starts with `/`, not `//`).
 *
 * @param {unknown} raw
 * @param {string} prefix
 * @returns {string}
 */
export function sanitizeNextUrl(raw, prefix = '') {
  const fallback = `${prefix}/`;
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return fallback;
  return trimmed;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * CSP-clean (no inline script/style) HTML password gate form.
 *
 * @param {{
 *   action: string,
 *   title: string,
 *   subtitle?: string,
 *   passwordLabel: string,
 *   submitLabel: string,
 *   errorMessage?: string,
 *   next?: string,
 *   lang?: string,
 * }} opts
 * @returns {string}
 */
export function renderGateHtml({
  action,
  title,
  subtitle,
  passwordLabel,
  submitLabel,
  errorMessage,
  next,
  lang = DEFAULT_LANG,
}) {
  return [
    '<!doctype html>',
    `<html lang="${escapeHtml(lang)}">`,
    '  <head>',
    '    <meta charset="utf-8">',
    '    <meta name="viewport" content="width=device-width, initial-scale=1">',
    `    <title>${escapeHtml(title)}</title>`,
    '  </head>',
    '  <body>',
    '    <main>',
    `      <h1>${escapeHtml(title)}</h1>`,
    subtitle ? `      <p>${escapeHtml(subtitle)}</p>` : '',
    errorMessage ? `      <p role="alert">${escapeHtml(errorMessage)}</p>` : '',
    `      <form method="post" action="${escapeHtml(action)}">`,
    next ? `        <input type="hidden" name="next" value="${escapeHtml(next)}">` : '',
    `        <label>${escapeHtml(passwordLabel)} <input type="password" name="password" required autofocus></label>`,
    `        <button type="submit">${escapeHtml(submitLabel)}</button>`,
    '      </form>',
    '    </main>',
    '  </body>',
    '</html>',
    '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * @param {import('express').Request} req
 * @param {{ gatePassword?: string, sessionSecret: string }} config
 * @returns {boolean}
 */
export function isAppGateUnlocked(req, config) {
  if (!config.gatePassword) return true;
  const raw = parseCookies(req.headers.cookie)[APP_GATE_COOKIE];
  return verifyGateToken(config.sessionSecret, 'app-gate', gateVersion(config.gatePassword), raw);
}

/**
 * App-level gate router + middleware. When `config.gatePassword` is set,
 * every route except `/healthz`, `/metrics`, and `/gate` requires passing this
 * gate first (before any public page, embed, API, or staff login).
 *
 * @param {{
 *   config: { gatePassword?: string, sessionSecret: string, baseUrl: string, isProduction: boolean },
 *   guard?: ReturnType<typeof createLoginGuard>,
 * }} deps
 * @returns {import('express').Router}
 */
export function createAppGateRouter({ config, guard = createLoginGuard() }) {
  const router = Router();
  if (!config.gatePassword) return router;

  const prefix = basePath(config.baseUrl);
  const sameOrigin = requireSameOrigin(config.baseUrl);
  const limit = rateLimit(GATE_RATE_LIMIT);
  const formBody = express.urlencoded({ extended: false, limit: '8kb' });

  const renderPage = (req, { errorMessage, next } = {}) => {
    const lang = requestLang(req);
    return renderGateHtml({
      action: `${prefix}/gate`,
      title: t('gate.appTitle', undefined, lang),
      subtitle: t('gate.appSubtitle', undefined, lang),
      passwordLabel: t('gate.passwordLabel', undefined, lang),
      submitLabel: t('gate.submit', undefined, lang),
      errorMessage,
      next: next ?? sanitizeNextUrl(req.originalUrl, prefix),
      lang,
    });
  };

  router.get('/gate', (req, res) => {
    if (isAppGateUnlocked(req, config)) {
      res.redirect(302, sanitizeNextUrl(req.query.next, prefix));
      return;
    }
    res.set('Cache-Control', 'no-store');
    res
      .status(200)
      .type('text/html; charset=utf-8')
      .send(renderPage(req, { next: sanitizeNextUrl(req.query.next, prefix) }));
  });

  router.post('/gate', limit, formBody, sameOrigin, (req, res) => {
    const key = `app:${req.ip ?? 'unknown'}`;
    const lang = requestLang(req);
    const state = guard.check(key);
    const wantsJson = req.accepts(['html', 'json']) === 'json';
    if (state.locked) {
      res.set('Retry-After', String(state.retryAfterSeconds));
      res.set('Cache-Control', 'no-store');
      if (wantsJson) {
        res.status(429).json({ error: 'Too many failed attempts, try again later' });
        return;
      }
      res
        .status(429)
        .type('text/html; charset=utf-8')
        .send(
          renderPage(req, {
            errorMessage: t('gate.tooManyAttempts', undefined, lang),
            next: sanitizeNextUrl(req.body?.next, prefix),
          }),
        );
      return;
    }

    if (!verifyPassword(req.body?.password, config.gatePassword)) {
      guard.fail(key);
      res.set('Cache-Control', 'no-store');
      if (wantsJson) {
        res.status(401).json({ error: 'Invalid password' });
        return;
      }
      res
        .status(401)
        .type('text/html; charset=utf-8')
        .send(
          renderPage(req, {
            errorMessage: t('gate.invalidPassword', undefined, lang),
            next: sanitizeNextUrl(req.body?.next, prefix),
          }),
        );
      return;
    }

    guard.succeed(key);
    const sealed = sealGateToken(
      config.sessionSecret,
      'app-gate',
      gateVersion(config.gatePassword),
    );
    res.cookie(APP_GATE_COOKIE, sealed, {
      ...cookieOptions(config),
      maxAge: GATE_TTL_MS,
    });
    if (wantsJson) {
      res.json({ ok: true });
      return;
    }
    res.redirect(302, sanitizeNextUrl(req.body?.next, prefix));
  });

  router.use((req, res, next) => {
    if (isAppGateUnlocked(req, config)) {
      next();
      return;
    }
    res.set('Cache-Control', 'no-store');
    const isApiOrScript =
      req.path.startsWith('/api/') ||
      req.path.startsWith('/mcp') ||
      req.path.startsWith('/.well-known/') ||
      req.path === '/embed.js' ||
      req.path === '/embed/v1.js';
    if (!isApiOrScript && req.method === 'GET' && req.accepts('html') === 'html') {
      res.status(401).type('text/html; charset=utf-8').send(renderPage(req));
      return;
    }
    if (req.path === '/embed.js' || req.path === '/embed/v1.js') {
      res.status(401).type('text/plain').send('Site gate password required');
      return;
    }
    res.status(401).json({ error: 'Site gate password required', appGateRequired: true });
  });

  return router;
}

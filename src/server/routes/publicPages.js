import express, { Router } from 'express';
import { resolveGraveyard } from '../auth/db.js';
import {
  GATE_RATE_LIMIT,
  GATE_TTL_MS,
  gateVersion,
  isTenantGateUnlocked,
  loadTenantGate,
  renderGateHtml,
  sanitizeNextUrl,
  sealGateToken,
  tenantGateCookieName,
  verifyGatePassword,
} from '../auth/gate.js';
import { createLoginGuard } from '../auth/local.js';
import { requireSameOrigin } from '../auth/middleware.js';
import { cookieOptions } from '../auth/session.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { SLUG_PATTERN } from '../services/tenancy.js';
import { entryAssets, readViteManifest } from '../web/manifest.js';
import { basePath, policyUrl, TDM_RESERVATION } from '../tdm/notice.js';
import { loadTenantRights } from '../tdm/service.js';
import { DEFAULT_LANG, t } from '../../web/shared/i18n/index.js';
import { applyLangChoice, requestLang } from '../i18n/request.js';

/** Content-Security-Policy for the public page: same-origin resources only, framable anywhere. */
export const PUBLIC_PAGE_CSP = [
  "default-src 'self'",
  "img-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  'frame-ancestors *',
].join('; ');

/** Content-Security-Policy when the tenant forbids embedding. */
export const PUBLIC_PAGE_NO_EMBED_CSP = [
  "default-src 'self'",
  "img-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * @param {unknown} value
 * @returns {string} the value with HTML-special characters escaped
 */
export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * The HTML shell of the public map page. The map is drawn by the public
 * bundle from the data attributes; there is no inline script or style.
 *
 * @param {{ baseUrl: string, tenant: string, graveyard: string, name: string,
 *   entry: { file: string, css: string[] }, search?: boolean, tdmPolicy: string,
 *   lang?: string }} page
 * @returns {string}
 */
export function renderPublicPage({
  baseUrl,
  tenant,
  graveyard,
  name,
  entry,
  search = false,
  tdmPolicy,
  lang = DEFAULT_LANG,
}) {
  const assets = `${baseUrl}/assets`;
  const prefix = search ? 's' : 'm';
  const pageUrl = `${baseUrl}/${prefix}/${encodeURIComponent(tenant)}/${encodeURIComponent(graveyard)}`;
  const title = `${name} · ${t('app.title', undefined, lang)}`;
  const styles = entry.css.map(
    (file) =>
      `    <link rel="stylesheet" href="${assets}/${escapeHtml(file.replace(/^assets\//, ''))}">`,
  );
  return [
    '<!doctype html>',
    `<html lang="${escapeHtml(lang)}">`,
    '  <head>',
    '    <meta charset="utf-8">',
    '    <meta name="viewport" content="width=device-width, initial-scale=1">',
    `    <title>${escapeHtml(title)}</title>`,
    `    <meta property="og:title" content="${escapeHtml(name)}">`,
    '    <meta property="og:type" content="website">',
    `    <meta property="og:url" content="${escapeHtml(pageUrl)}">`,
    `    <meta name="tdm-reservation" content="${TDM_RESERVATION}">`,
    `    <meta name="tdm-policy" content="${escapeHtml(tdmPolicy)}">`,
    ...styles,
    '  </head>',
    '  <body>',
    `    <main id="sigma-public" data-tenant="${escapeHtml(tenant)}" data-graveyard="${escapeHtml(graveyard)}" data-api-base="${escapeHtml(`${baseUrl}/api/public`)}" data-name="${escapeHtml(name)}" data-lang="${escapeHtml(lang)}"${search ? ' data-search="true"' : ''}>`,
    `      <noscript><p>${escapeHtml(t('map.noScript', undefined, lang))}</p></noscript>`,
    '    </main>',
    `    <script type="module" src="${assets}/${escapeHtml(entry.file.replace(/^assets\//, ''))}"></script>`,
    '  </body>',
    '</html>',
    '',
  ].join('\n');
}

/**
 * Server-rendered public page at /m/:tenant/:graveyard.
 *
 * @param {{
 *   pool: import('pg').Pool,
 *   baseUrl?: string,
 *   secret?: string,
 *   isProduction?: boolean,
 *   distDir: string,
 * }} deps
 * @returns {import('express').Router}
 */
export function createPublicPageRouter({ pool, baseUrl, secret, isProduction = false, distDir }) {
  const router = Router();
  const prefix = baseUrl ? basePath(baseUrl) : '';
  const guard = createLoginGuard();
  const gateLimit = rateLimit(GATE_RATE_LIMIT);
  const formBody = express.urlencoded({ extended: false, limit: '8kb' });

  /**
   * Renders the tenant password gate HTML page.
   */
  const renderTenantGate = (req, { tenant, tenantName, errorMessage, next }) => {
    const lang = requestLang(req);
    return renderGateHtml({
      action: `${prefix}/gate/t/${encodeURIComponent(tenant)}`,
      title: tenantName || tenant,
      subtitle: t('gate.tenantSubtitle', undefined, lang),
      passwordLabel: t('gate.passwordLabel', undefined, lang),
      submitLabel: t('gate.submit', undefined, lang),
      errorMessage,
      next: next ?? sanitizeNextUrl(req.originalUrl, prefix),
      lang,
    });
  };

  /** Sends the public shell for a graveyard; `search` adds the search page. */
  const sendShell =
    (search, tenantFor = (req) => req.params.tenant) =>
    async (req, res, next) => {
      try {
        const tenant = await tenantFor(req);
        const { graveyard } = req.params;
        if (!tenant || !SLUG_PATTERN.test(tenant) || !SLUG_PATTERN.test(graveyard)) {
          res.status(404).type('text/plain').send('Not found');
          return;
        }
        const resolved = await resolveGraveyard(pool, tenant, graveyard);
        if (!resolved) {
          res.status(404).type('text/plain').send('Not found');
          return;
        }
        const gate = await loadTenantGate(pool, tenant);
        const allowEmbed = gate ? gate.allowEmbed : true;
        const csp = allowEmbed ? PUBLIC_PAGE_CSP : PUBLIC_PAGE_NO_EMBED_CSP;

        if (gate?.passwordHash && secret) {
          if (
            !isTenantGateUnlocked(req, {
              secret,
              tenantSlug: tenant,
              passwordHash: gate.passwordHash,
            })
          ) {
            const lang = requestLang(req);
            applyLangChoice(req, res);
            res.set('Content-Security-Policy', csp);
            res.set('Cache-Control', 'no-store');
            res
              .status(401)
              .type('text/html; charset=utf-8')
              .send(renderTenantGate(req, { tenant, tenantName: gate.tenantName, lang }));
            return;
          }
        }

        const entry = entryAssets(readViteManifest(distDir), 'public/main.js');
        if (!entry) {
          res
            .status(503)
            .type('text/plain')
            .send('The public bundle is not built (npm run build).');
          return;
        }
        const rights = await loadTenantRights(pool, tenant);
        const lang = requestLang(req);
        applyLangChoice(req, res);
        const html = renderPublicPage({
          baseUrl: baseUrl ?? '',
          tenant,
          graveyard,
          name: resolved.graveyardName,
          entry,
          search,
          lang,
          tdmPolicy: policyUrl({
            baseUrl: baseUrl ?? '',
            tenant,
            customUrl: rights?.tdm_policy_url,
          }),
        });
        res.set('Content-Security-Policy', csp);
        res.set('Cache-Control', gate?.passwordHash ? 'private, no-store' : 'public, max-age=60');
        res.type('text/html; charset=utf-8').send(html);
      } catch (err) {
        next(err);
      }
    };

  const gateMiddlewares = [gateLimit, formBody];
  if (baseUrl) gateMiddlewares.push(requireSameOrigin(baseUrl));

  router.post('/gate/t/:tenant', ...gateMiddlewares, async (req, res, next) => {
    try {
      const { tenant } = req.params;
      if (!SLUG_PATTERN.test(tenant)) {
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      const gate = await loadTenantGate(pool, tenant);
      if (!gate) {
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      const target = sanitizeNextUrl(req.body?.next, prefix);
      if (!gate.passwordHash || !secret) {
        res.redirect(302, target);
        return;
      }

      const lang = requestLang(req);
      const csp = gate.allowEmbed ? PUBLIC_PAGE_CSP : PUBLIC_PAGE_NO_EMBED_CSP;
      const key = `tenant:${tenant}:${req.ip ?? 'unknown'}`;
      const state = guard.check(key);
      if (state.locked) {
        res.set('Retry-After', String(state.retryAfterSeconds));
        res.set('Content-Security-Policy', csp);
        res.set('Cache-Control', 'no-store');
        res
          .status(429)
          .type('text/html; charset=utf-8')
          .send(
            renderTenantGate(req, {
              tenant,
              tenantName: gate.tenantName,
              errorMessage: t('gate.tooManyAttempts', undefined, lang),
              next: target,
            }),
          );
        return;
      }

      if (!verifyGatePassword(req.body?.password, gate.passwordHash)) {
        guard.fail(key);
        res.set('Content-Security-Policy', csp);
        res.set('Cache-Control', 'no-store');
        res
          .status(401)
          .type('text/html; charset=utf-8')
          .send(
            renderTenantGate(req, {
              tenant,
              tenantName: gate.tenantName,
              errorMessage: t('gate.invalidPassword', undefined, lang),
              next: target,
            }),
          );
        return;
      }

      guard.succeed(key);
      const sealed = sealGateToken(secret, `tenant-gate:${tenant}`, gateVersion(gate.passwordHash));
      res.cookie(tenantGateCookieName(tenant), sealed, {
        ...cookieOptions({ baseUrl: baseUrl ?? 'http://localhost', isProduction }),
        maxAge: GATE_TTL_MS,
      });
      res.redirect(302, target);
    } catch (err) {
      next(err);
    }
  });

  // A tenant with its own public host (public_base_url) serves its map at
  // /m/<graveyard> on that host; the tenant comes from the request host.
  router.get(
    '/m/:graveyard',
    sendShell(false, async (req) => {
      const { rows } = await pool.query('SELECT * FROM tenant_by_public_host($1)', [
        String(req.hostname ?? '').toLowerCase(),
      ]);
      return rows[0]?.tenant_slug ?? null;
    }),
  );
  router.get('/m/:tenant/:graveyard', sendShell(false));
  // Standalone search page: the same shell, with the search above the map.
  router.get('/s/:tenant/:graveyard', sendShell(true));

  return router;
}

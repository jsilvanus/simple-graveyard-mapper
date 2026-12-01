import { Router } from 'express';
import { resolveGraveyard } from '../auth/db.js';
import { SLUG_PATTERN } from '../services/tenancy.js';
import { entryAssets, readViteManifest } from '../web/manifest.js';
import { policyUrl, TDM_RESERVATION } from '../tdm/notice.js';
import { loadTenantRights } from '../tdm/service.js';
import { DEFAULT_LANG, t } from '../../web/shared/i18n/index.js';
import { applyLangChoice, requestLang } from '../i18n/request.js';

/** Content-Security-Policy for the public page: same-origin resources only, framable anywhere. */
export const PUBLIC_PAGE_CSP = [
  "default-src 'self'",
  "img-src 'self' data:",
  "style-src 'self'",
  "script-src 'self'",
  "connect-src 'self'",
  'frame-ancestors *',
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
 * @param {{ pool: import('pg').Pool, baseUrl?: string, distDir: string }} deps
 * @returns {import('express').Router}
 */
export function createPublicPageRouter({ pool, baseUrl, distDir }) {
  const router = Router();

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
        res.set('Content-Security-Policy', PUBLIC_PAGE_CSP);
        res.set('Cache-Control', 'public, max-age=60');
        res.type('text/html; charset=utf-8').send(html);
      } catch (err) {
        next(err);
      }
    };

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

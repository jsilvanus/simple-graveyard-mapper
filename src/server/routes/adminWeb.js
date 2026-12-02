import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Router } from 'express';
import { basePath } from '../tdm/notice.js';

function localSignInHtml(prefix) {
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>Sign in</title></head><body>',
    '<main><h1>Sign in</h1>',
    `<form method="post" action="${prefix}/auth/local">`,
    '<label>Admin password <input type="password" name="password" required></label> ',
    '<button type="submit">Sign in</button>',
    '</form></main></body></html>',
  ].join('');
}

function devSignInHtml(prefix) {
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>Dev sign in</title></head><body>',
    '<main><h1>Dev sign in</h1><ul>',
    `<li><a href="${prefix}/auth/dev?user=dev-platform">Superuser (dev-platform)</a></li>`,
    `<li><a href="${prefix}/auth/dev?user=dev-admin">Tenant Admin (dev-admin)</a></li>`,
    `<li><a href="${prefix}/auth/dev?user=dev-mapper">Mapper (dev-mapper)</a></li>`,
    `<li><a href="${prefix}/auth/dev?user=dev-viewer">Viewer (dev-viewer)</a></li>`,
    '</ul></main></body></html>',
  ].join('');
}

/**
 * Serves the public root search app (`/`) and the gated admin app (`/admin/`).
 *
 * @param {{ distDir: string, baseUrl?: string, authMode?: string }} options
 * @returns {import('express').Router}
 */
export function createAdminWebRouter({ distDir, baseUrl = 'http://localhost', authMode }) {
  const router = Router();
  const homeIndex = join(distDir, 'home', 'index.html');
  const adminIndex = join(distDir, 'admin', 'index.html');
  const prefix = basePath(baseUrl);

  router.get('/', (_req, res) => {
    if (!existsSync(homeIndex)) {
      res.status(503).type('text/plain').send('Public search build is missing. Run npm run build.');
      return;
    }
    const html = readFileSync(homeIndex, 'utf8')
      .replace('<head>', `<head>\n    <base href="${prefix}/">`)
      .replaceAll('../assets/', `${prefix}/assets/`);
    res.set('Cache-Control', 'no-store');
    res.type('text/html; charset=utf-8').send(html);
  });

  // Non-strict matching: '/admin' also matches '/admin/', so the redirect
  // handler only redirects paths without a trailing slash.
  router.get('/admin', (req, res, next) => {
    if (req.path.endsWith('/')) {
      next();
      return;
    }
    res.redirect(302, 'admin/');
  });

  router.get('/admin', (req, res, next) => {
    if (authMode && !req.user) {
      if (authMode === 'oidc' || authMode === 'both') {
        res.redirect(302, `${prefix}/auth/login`);
        return;
      }
      if (authMode === 'local') {
        res.status(401).type('text/html; charset=utf-8').send(localSignInHtml(prefix));
        return;
      }
      if (authMode === 'dev') {
        res.status(401).type('text/html; charset=utf-8').send(devSignInHtml(prefix));
        return;
      }
    }
    if (!existsSync(adminIndex)) {
      res.status(503).type('text/plain').send('Admin build is missing. Run npm run build.');
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.sendFile(adminIndex, (err) => {
      if (err) next(err);
    });
  });

  return router;
}

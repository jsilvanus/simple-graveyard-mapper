import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Router } from 'express';

/**
 * Serves the admin single-page app. `/admin` redirects to `/admin/`, and
 * `/admin/` returns the built `admin/index.html` with `no-store`, so a new
 * build is picked up at once. Asset URLs in that page are relative, so the
 * app works under any path prefix.
 *
 * @param {{ distDir: string }} options directory holding the Vite build (`dist/`)
 * @returns {import('express').Router}
 */
export function createAdminWebRouter({ distDir }) {
  const router = Router();
  const indexFile = join(distDir, 'admin', 'index.html');

  // Non-strict matching: '/admin' also matches '/admin/', so the redirect
  // handler only redirects paths without a trailing slash.
  router.get('/admin', (req, res, next) => {
    if (req.path.endsWith('/')) {
      next();
      return;
    }
    res.redirect(302, 'admin/');
  });

  router.get('/admin', (_req, res, next) => {
    if (!existsSync(indexFile)) {
      res.status(503).type('text/plain').send('Admin build is missing. Run npm run build.');
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.sendFile(indexFile, (err) => {
      if (err) next(err);
    });
  });

  return router;
}

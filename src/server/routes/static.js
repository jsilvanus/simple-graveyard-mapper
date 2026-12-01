import { join } from 'node:path';
import express, { Router } from 'express';

/** One year, in seconds: the cache lifetime for files whose names carry a content hash. */
export const IMMUTABLE_SECONDS = 31536000;

/**
 * Static files from the build output. Hashed bundles under /assets are cached
 * forever. Embed scripts are served from fixed names; /embed/v1.js is immutable
 * and /embed.js is the short-cache "latest" alias.
 *
 * Both are read by other origins (the embed widget, the public API), so they
 * send `Cross-Origin-Resource-Policy: cross-origin`, which overrides helmet's
 * default for these responses only.
 *
 * @param {{ distDir: string }} options absolute path of the build output (dist/)
 * @returns {import('express').Router}
 */
export function createStaticRouter({ distDir }) {
  const router = Router();

  /** @type {import('express').RequestHandler} */
  const crossOrigin = (_req, res, next) => {
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
  };

  router.use(
    '/assets',
    crossOrigin,
    express.static(join(distDir, 'assets'), {
      index: false,
      fallthrough: true,
      maxAge: IMMUTABLE_SECONDS * 1000,
      immutable: true,
    }),
  );

  const embedFile = join(distDir, 'embed', 'sigma-embed.js');
  /**
   * @param {string} cacheControl
   * @returns {import('express').RequestHandler}
   */
  const sendScript = (cacheControl) => (_req, res, next) => {
    res.set('Cache-Control', cacheControl);
    res.type('text/javascript');
    res.sendFile(embedFile, (err) => {
      if (!err) return;
      if (err.code === 'ENOENT') {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      next(err);
    });
  };

  router.get(
    '/embed/v1.js',
    crossOrigin,
    sendScript(`public, max-age=${IMMUTABLE_SECONDS}, immutable`),
  );
  router.get('/embed.js', crossOrigin, sendScript('public, max-age=300'));

  return router;
}

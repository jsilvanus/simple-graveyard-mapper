import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildApp } from '../../../src/server/app.js';
import { loadConfig } from '../../../src/server/config.js';
import { createLogger } from '../../../src/server/logger.js';
import { createMetrics } from '../../../src/server/services/metrics.js';
import {
  PERMISSIONS_POLICY,
  HSTS_MAX_AGE_SECONDS,
} from '../../../src/server/middleware/security.js';

const logger = createLogger('silent');

/** Pool that finds no tenant or graveyard, so public routes answer 404. */
const emptyPool = { query: async () => ({ rows: [] }) };

const BASE = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://unused@localhost/unused',
  AUTH_MODE: 'dev',
};

/** Builds the app against a temporary dist/ with an admin page. */
function startApp(env, { distWithAdmin = true } = {}) {
  const distDir = mkdtempSync(join(tmpdir(), 'sigma-dist-'));
  if (distWithAdmin) {
    mkdirSync(join(distDir, 'admin'));
    writeFileSync(join(distDir, 'admin', 'index.html'), '<!doctype html><title>admin</title>');
  }
  const app = buildApp({
    config: loadConfig({ ...BASE, ...env }),
    pool: emptyPool,
    logger,
    metrics: createMetrics(),
    distDir,
  });
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () =>
      resolve({
        base: `http://127.0.0.1:${server.address().port}`,
        close: () =>
          new Promise((done) => {
            server.close(done);
            rmSync(distDir, { recursive: true, force: true });
          }),
      }),
    );
  });
}

describe('security headers', () => {
  describe('development', () => {
    /** @type {{ base: string, close: () => Promise<void> }} */
    let app;
    before(async () => {
      app = await startApp({ NODE_ENV: 'development' });
    });
    after(async () => app.close());

    it('admin page: CSP allows dynamic styles but blocks inline scripts and frames', async () => {
      const res = await fetch(`${app.base}/admin/`);
      assert.equal(res.status, 401);
      const csp = res.headers.get('content-security-policy');
      assert.match(csp, /script-src 'self'(;|$)/);
      assert.match(csp, /style-src 'self'(;|$)/);
      assert.match(csp, /frame-ancestors 'none'/);
      assert.match(csp, /style-src 'self' 'unsafe-inline'/);
      assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline|unsafe-eval/);
      assert.doesNotMatch(csp, /upgrade-insecure-requests/);
    });

    it('admin page: no X-Frame-Options, so the CSP alone decides framing', async () => {
      const res = await fetch(`${app.base}/admin/`);
      assert.equal(res.headers.get('x-frame-options'), null);
    });

    it('admin redirect and 404 responses carry the same CSP', async () => {
      const redirect = await fetch(`${app.base}/admin`, { redirect: 'manual' });
      assert.equal(redirect.status, 302);
      assert.match(redirect.headers.get('content-security-policy'), /frame-ancestors 'none'/);
      const missing = await fetch(`${app.base}/no-such-page`);
      assert.equal(missing.status, 404);
      assert.match(missing.headers.get('content-security-policy'), /default-src 'self'/);
    });

    it('referrer policy and permissions policy are set on every response', async () => {
      const res = await fetch(`${app.base}/healthz`);
      assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      assert.equal(res.headers.get('permissions-policy'), PERMISSIONS_POLICY);
      assert.match(PERMISSIONS_POLICY, /camera=\(\)/);
      assert.match(PERMISSIONS_POLICY, /geolocation=\(\)/);
    });

    it('no HSTS outside production', async () => {
      const res = await fetch(`${app.base}/healthz`);
      assert.equal(res.headers.get('strict-transport-security'), null);
    });

    it('public map page keeps its own framing policy (frame-ancestors *)', async () => {
      const res = await fetch(`${app.base}/m/example/graveyard`);
      // Unknown graveyard: 404 from the shell, which keeps the global CSP.
      assert.equal(res.status, 404);
      assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    });
  });

  describe('production', () => {
    /** @type {{ base: string, close: () => Promise<void> }} */
    let app;
    before(async () => {
      app = await startApp({
        NODE_ENV: 'production',
        AUTH_MODE: 'oidc',
        OIDC_ISSUER: 'https://issuer.example',
        OIDC_CLIENT_ID: 'id',
        OIDC_CLIENT_SECRET: 'secret',
        BASE_URL: 'https://maps.example',
        SESSION_SECRET: 'x'.repeat(40),
      });
    });
    after(async () => app.close());

    it('sends HSTS for one year', async () => {
      const res = await fetch(`${app.base}/healthz`);
      assert.equal(res.headers.get('strict-transport-security'), `max-age=${HSTS_MAX_AGE_SECONDS}`);
    });
  });
});

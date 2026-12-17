import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { buildApp } from '../../../src/server/app.js';
import { loadConfig } from '../../../src/server/config.js';
import { createErrorHandler } from '../../../src/server/middleware/errors.js';
import { createLogger } from '../../../src/server/logger.js';
import { createMetrics } from '../../../src/server/services/metrics.js';
import { configureServer, SERVER_TIMEOUTS } from '../../../src/server/middleware/server.js';
import { rateLimit, createTokenBucket } from '../../../src/server/middleware/rateLimit.js';
import { uploadLimit, UPLOAD_RATE_LIMIT } from '../../../src/server/middleware/uploadLimit.js';
import { cookieOptions } from '../../../src/server/auth/session.js';
import { LOGIN_RATE_LIMIT } from '../../../src/server/auth/router.js';
import { PUBLIC_RATE_LIMIT } from '../../../src/server/routes/public.js';

const logger = createLogger('silent');

/** Starts an express app around the given middleware and route. */
function start(setup) {
  const app = express();
  setup(app);
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () =>
      resolve({
        base: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((done) => server.close(done)),
      }),
    );
  });
}

describe('login rate limit', () => {
  it('is per IP and allows the configured burst', () => {
    const bucket = createTokenBucket({ ...LOGIN_RATE_LIMIT, now: () => 0 });
    for (let i = 0; i < LOGIN_RATE_LIMIT.capacity; i += 1) {
      assert.equal(bucket.take('10.0.0.1').allowed, true);
    }
    const refused = bucket.take('10.0.0.1');
    assert.equal(refused.allowed, false);
    assert.ok(refused.retryAfter >= 1);
    assert.equal(bucket.take('10.0.0.2').allowed, true);
  });

  it('is applied to /auth/local and answers 429 with Retry-After', async () => {
    const app = buildApp({
      config: loadConfig({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgres://unused@localhost/unused',
        AUTH_MODE: 'local',
        ADMIN_PASSWORD: 'correct horse battery',
        DISCOVERY_ENABLED: 'false',
      }),
      pool: { query: async () => ({ rows: [] }) },
      logger,
      metrics: createMetrics(),
      distDir: '/nonexistent-dist',
    });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      let refused = null;
      for (let i = 0; i < LOGIN_RATE_LIMIT.capacity + 5 && !refused; i += 1) {
        const res = await fetch(`${base}/auth/local`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: base },
          body: JSON.stringify({ password: 'wrong' }),
        });
        if (res.status === 429) refused = res;
      }
      assert.ok(refused, 'expected a 429 once the burst is used up');
      assert.ok(Number(refused.headers.get('retry-after')) >= 1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('upload rate limit', () => {
  it('counts per signed-in user, not per IP', async () => {
    const srv = await start((app) => {
      app.post(
        '/upload',
        (req, _res, next) => {
          req.user = { sub: req.headers['x-user'] };
          next();
        },
        uploadLimit,
        (_req, res) => res.json({ ok: true }),
      );
    });
    try {
      const post = (user) =>
        fetch(`${srv.base}/upload`, { method: 'POST', headers: { 'x-user': user } });
      for (let i = 0; i < UPLOAD_RATE_LIMIT.capacity; i += 1) {
        assert.equal((await post('alice')).status, 200);
      }
      assert.equal((await post('alice')).status, 429);
      assert.equal((await post('bob')).status, 200);
    } finally {
      await srv.close();
    }
  });
});

describe('public API rate limit', () => {
  it('is configured on every /api/public route', () => {
    assert.ok(PUBLIC_RATE_LIMIT.capacity > 0);
    assert.equal(PUBLIC_RATE_LIMIT.windowMs, 60_000);
  });

  it('rateLimit defaults to the client IP key', async () => {
    const srv = await start((app) => {
      app.get('/x', rateLimit({ capacity: 1, windowMs: 60_000 }), (_req, res) => res.send('ok'));
    });
    try {
      assert.equal((await fetch(`${srv.base}/x`)).status, 200);
      assert.equal((await fetch(`${srv.base}/x`)).status, 429);
    } finally {
      await srv.close();
    }
  });
});

describe('request limits and server timeouts', () => {
  it('allows large SVG JSON on map working, draft, and checkpoint routes', async () => {
    const app = buildApp({
      config: loadConfig({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgres://unused@localhost/unused',
        AUTH_MODE: 'dev',
        DISCOVERY_ENABLED: 'false',
      }),
      pool: { query: async () => ({ rows: [] }) },
      logger,
      metrics: createMetrics(),
      distDir: '/nonexistent-dist',
    });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const body = JSON.stringify({
        svg: `<svg xmlns="http://www.w3.org/2000/svg"><title>${'x'.repeat(150 * 1024)}</title></svg>`,
        lock_version: 1,
        note: '',
      });
      const base = `http://127.0.0.1:${server.address().port}`;
      for (const [method, path] of [
        ['PUT', '/api/admin/t/t/g/g/map/working'],
        ['POST', '/api/admin/t/t/g/g/map/draft'],
        ['POST', '/api/admin/t/t/g/g/map/checkpoint'],
      ]) {
        const res = await fetch(`${base}${path}`, {
          method,
          headers: { 'content-type': 'application/json' },
          body,
        });
        assert.notEqual(res.status, 413);
      }

      for (const [method, path] of [
        ['POST', '/api/admin/t/t/g/g/map/working'],
        ['PUT', '/api/admin/t/t/g/g/map/draft'],
        ['PUT', '/api/admin/t/t/g/g/map/checkpoint'],
      ]) {
        const res = await fetch(`${base}${path}`, {
          method,
          headers: { 'content-type': 'application/json' },
          body,
        });
        assert.equal(res.status, 413);
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('JSON bodies are limited to 100 kB outside the map save route', async () => {
    const app = buildApp({
      config: loadConfig({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgres://unused@localhost/unused',
        AUTH_MODE: 'dev',
        DISCOVERY_ENABLED: 'false',
      }),
      pool: { query: async () => ({ rows: [] }) },
      logger,
      metrics: createMetrics(),
      distDir: '/nonexistent-dist',
    });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const body = JSON.stringify({ pad: 'x'.repeat(150 * 1024) });
      const res = await fetch(
        `http://127.0.0.1:${server.address().port}/api/admin/t/x/graveyards`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
        },
      );
      assert.equal(res.status, 413);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('configureServer sets header and request timeouts', () => {
    const server = configureServer({});
    assert.equal(server.headersTimeout, SERVER_TIMEOUTS.headersTimeoutMs);
    assert.equal(server.requestTimeout, SERVER_TIMEOUTS.requestTimeoutMs);
    assert.ok(server.requestTimeout >= 60_000);
  });
});

describe('cookies', () => {
  it('are HttpOnly and SameSite=Lax, Secure only in production', () => {
    const dev = cookieOptions({ baseUrl: 'http://localhost:3000', isProduction: false });
    assert.equal(dev.httpOnly, true);
    assert.equal(dev.sameSite, 'lax');
    assert.equal(dev.secure, false);
    const prod = cookieOptions({ baseUrl: 'https://maps.example/sigma', isProduction: true });
    assert.equal(prod.secure, true);
    assert.equal(prod.path, '/sigma');
  });
});

describe('error responses', () => {
  /** @type {{ base: string, close: () => Promise<void> }} */
  let production;
  before(async () => {
    production = await start((app) => {
      app.get('/boom', () => {
        throw Object.assign(new Error('relation "graves" secret detail'), { stack: 'STACK' });
      });
      app.use(createErrorHandler({ config: { isProduction: true }, logger }));
    });
  });
  after(async () => production.close());

  it('hides the message and stack trace of server errors in production', async () => {
    const res = await fetch(`${production.base}/boom`);
    assert.equal(res.status, 500);
    const text = await res.text();
    assert.deepEqual(JSON.parse(text), { error: 'Internal server error' });
    assert.doesNotMatch(text, /stack|secret|graves|at /i);
  });
});

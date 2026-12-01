import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { buildApp } from '../../src/server/app.js';
import { loadConfig } from '../../src/server/config.js';
import { createLogger } from '../../src/server/logger.js';
import { createMetrics } from '../../src/server/services/metrics.js';

const TOKEN = 'metrics-token-0123456789';
const logger = createLogger('silent');

/** @param {{ ok?: boolean }} [options] */
function fakePool({ ok = true } = {}) {
  return {
    query: async () => {
      if (!ok) throw new Error('database is down');
      return { rows: [{ '?column?': 1 }] };
    },
  };
}

/**
 * @param {ReturnType<typeof loadConfig>} config
 * @param {{ ok?: boolean }} [poolOptions]
 */
function start(config, poolOptions) {
  const app = buildApp({
    config,
    pool: fakePool(poolOptions),
    logger,
    metrics: createMetrics(),
  });
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', (err) => {
      if (err) reject(err);
      else resolve({ server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

const testConfig = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://unused@localhost/unused',
  METRICS_BEARER_TOKEN: TOKEN,
});

describe('HTTP app', () => {
  /** @type {{ server: import('node:http').Server, base: string }} */
  let running;

  before(async () => {
    running = await start(testConfig);
  });

  after(async () => {
    await new Promise((resolve) => running.server.close(resolve));
  });

  it('GET /healthz returns 200 when the database answers', async () => {
    const res = await fetch(`${running.base}/healthz`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  });

  it('GET /metrics returns 401 without a token', async () => {
    const res = await fetch(`${running.base}/metrics`);
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('www-authenticate'), 'Bearer');
  });

  it('GET /metrics returns 401 with the wrong token', async () => {
    const res = await fetch(`${running.base}/metrics`, {
      headers: { authorization: 'Bearer not-the-token' },
    });
    assert.equal(res.status, 401);
  });

  it('GET /metrics returns 200 with the token and exposes request counters', async () => {
    await fetch(`${running.base}/healthz`);
    const res = await fetch(`${running.base}/metrics`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /sigma_http_requests_total\{method="GET",route="\/healthz",status="200"\}/);
  });

  it('unknown routes return a JSON 404', async () => {
    const res = await fetch(`${running.base}/no-such-route`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'Not found' });
  });

  it('malformed JSON bodies return a JSON 400', async () => {
    const res = await fetch(`${running.base}/no-such-route`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    assert.equal(res.status, 400);
    assert.ok((await res.json()).error);
  });
});

describe('HTTP app health and metrics edge cases', () => {
  it('GET /healthz returns 503 when the database is unreachable', async () => {
    const running = await start(testConfig, { ok: false });
    try {
      const res = await fetch(`${running.base}/healthz`);
      assert.equal(res.status, 503);
      assert.deepEqual(await res.json(), { status: 'unavailable' });
    } finally {
      await new Promise((resolve) => running.server.close(resolve));
    }
  });

  it('GET /metrics returns 404 in production when no token is configured', async () => {
    const productionConfig = loadConfig({
      NODE_ENV: 'production',
      BASE_URL: 'https://sigma.example.org',
      DATABASE_URL: 'postgres://unused@localhost/unused',
      SESSION_SECRET: 'x'.repeat(40),
      AUTH_MODE: 'local',
      ADMIN_PASSWORD: 'long-enough-password',
    });
    const running = await start(productionConfig);
    try {
      const res = await fetch(`${running.base}/metrics`);
      assert.equal(res.status, 404);
    } finally {
      await new Promise((resolve) => running.server.close(resolve));
    }
  });
});

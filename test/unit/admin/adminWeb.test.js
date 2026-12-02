import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { createAdminWebRouter } from '../../../src/server/routes/adminWeb.js';

/** Starts an app with the admin router on an ephemeral port. */
async function start(distDir, baseUrl) {
  const app = express();
  app.use(createAdminWebRouter({ distDir, baseUrl }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) };
}

test('/admin redirects to /admin/ and /admin/ serves the built page', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'sigma-dist-'));
  mkdirSync(join(dist, 'admin'));
  writeFileSync(join(dist, 'admin', 'index.html'), '<!doctype html><p>admin-shell</p>');
  const srv = await start(dist);
  try {
    const redirect = await fetch(`${srv.base}/admin`, { redirect: 'manual' });
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get('location'), 'admin/');

    const page = await fetch(`${srv.base}/admin/`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.match(await page.text(), /admin-shell/);
  } finally {
    await srv.close();
  }
});

test('/admin/ answers 503 when the build is missing', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'sigma-nodist-'));
  const srv = await start(dist);
  try {
    const res = await fetch(`${srv.base}/admin/`);
    assert.equal(res.status, 503);
  } finally {
    await srv.close();
  }
});

test('/ redirects to the admin page under the BASE_URL prefix', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'sigma-root-'));
  const srv = await start(dist, 'https://kehitys.example.fi/sigma');
  try {
    const res = await fetch(`${srv.base}/`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/sigma/admin/');
  } finally {
    await srv.close();
  }
});

test('/ redirects to /admin/ at the host root', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'sigma-root2-'));
  const srv = await start(dist, 'https://example.fi');
  try {
    const res = await fetch(`${srv.base}/`, { redirect: 'manual' });
    assert.equal(res.headers.get('location'), '/admin/');
  } finally {
    await srv.close();
  }
});

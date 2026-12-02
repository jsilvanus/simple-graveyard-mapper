import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { createAdminWebRouter } from '../../../src/server/routes/adminWeb.js';

/** Starts an app with the admin router on an ephemeral port. */
async function start(distDir, baseUrl, authMode, user) {
  const app = express();
  if (user) {
    app.use((req, _res, next) => {
      req.user = user;
      next();
    });
  }
  app.use(createAdminWebRouter({ distDir, baseUrl, authMode }));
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

test('/ serves the public search page and 503 when missing', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'sigma-home-'));
  const srv = await start(dist, 'https://kehitys.example.fi/sigma');
  try {
    const missing = await fetch(`${srv.base}/`);
    assert.equal(missing.status, 503);

    mkdirSync(join(dist, 'home'));
    writeFileSync(
      join(dist, 'home', 'index.html'),
      '<!doctype html><head></head><script src="../assets/home.js"></script><p>public-home</p>',
    );
    const ok = await fetch(`${srv.base}/`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    const body = await ok.text();
    assert.match(body, /public-home/);
    assert.match(body, /<base href="\/sigma\/">/);
    assert.match(body, /src="\/sigma\/assets\/home\.js"/);
  } finally {
    await srv.close();
  }
});

test('/admin/ redirects to OIDC login when unauthenticated in oidc mode', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'sigma-gated-'));
  mkdirSync(join(dist, 'admin'));
  writeFileSync(join(dist, 'admin', 'index.html'), '<!doctype html><p>admin-shell</p>');
  const srv = await start(dist, 'https://kehitys.example.fi/sigma', 'oidc');
  try {
    const res = await fetch(`${srv.base}/admin/`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/sigma/auth/login');
  } finally {
    await srv.close();
  }
});

test('/admin/ serves the built page when authenticated', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'sigma-authed-'));
  mkdirSync(join(dist, 'admin'));
  writeFileSync(join(dist, 'admin', 'index.html'), '<!doctype html><p>admin-shell</p>');
  const srv = await start(dist, 'https://kehitys.example.fi/sigma', 'oidc', { sub: 'u1' });
  try {
    const res = await fetch(`${srv.base}/admin/`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /admin-shell/);
  } finally {
    await srv.close();
  }
});

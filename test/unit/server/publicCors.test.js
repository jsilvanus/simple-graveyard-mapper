import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { matchAllowedOrigin, publicCors } from '../../../src/server/middleware/publicCors.js';

describe('matchAllowedOrigin', () => {
  const allowed = ['https://embed.example.org', 'http://127.0.0.1:4580'];

  it('matches exact origins only', () => {
    assert.equal(
      matchAllowedOrigin('https://embed.example.org', allowed),
      'https://embed.example.org',
    );
    assert.equal(matchAllowedOrigin('http://127.0.0.1:4580', allowed), 'http://127.0.0.1:4580');
  });

  it('refuses a trailing slash, another scheme, another port and subdomains', () => {
    assert.equal(matchAllowedOrigin('https://embed.example.org/', allowed), null);
    assert.equal(matchAllowedOrigin('http://embed.example.org', allowed), null);
    assert.equal(matchAllowedOrigin('https://embed.example.org:8443', allowed), null);
    assert.equal(matchAllowedOrigin('https://x.embed.example.org', allowed), null);
  });

  it('refuses the null origin, a missing origin and an empty list', () => {
    // CORS_ORIGINS is validated as exact origins, so 'null' can never be in the list.
    assert.equal(matchAllowedOrigin('null', allowed), null);
    assert.equal(matchAllowedOrigin(undefined, allowed), null);
    assert.equal(matchAllowedOrigin('', allowed), null);
    assert.equal(matchAllowedOrigin('https://embed.example.org', []), null);
  });
});

describe('publicCors middleware', () => {
  /** @type {import('node:http').Server} */
  let server;
  let base;

  before(async () => {
    const app = express();
    app.use(publicCors(['https://allowed.example.test']));
    app.get('/x', (_req, res) => res.json({ ok: true }));
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  it('sets the allow-origin header for an allowed origin', async () => {
    const res = await fetch(`${base}/x`, { headers: { Origin: 'https://allowed.example.test' } });
    assert.equal(res.headers.get('access-control-allow-origin'), 'https://allowed.example.test');
    assert.match(res.headers.get('vary'), /Origin/);
  });

  it('does not set it for any other origin', async () => {
    const res = await fetch(`${base}/x`, { headers: { Origin: 'https://other.example.test' } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  });

  it('answers a preflight with 204 for an allowed origin and 405 otherwise', async () => {
    const ok = await fetch(`${base}/x`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://allowed.example.test' },
    });
    assert.equal(ok.status, 204);
    const no = await fetch(`${base}/x`, { method: 'OPTIONS', headers: { Origin: 'null' } });
    assert.equal(no.status, 405);
  });

  it('accepts GET and HEAD, refuses other methods', async () => {
    const head = await fetch(`${base}/x`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    const put = await fetch(`${base}/x`, { method: 'PUT' });
    assert.equal(put.status, 405);
    assert.equal(put.headers.get('allow'), 'GET, HEAD');
  });
});

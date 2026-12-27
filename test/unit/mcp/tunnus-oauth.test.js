import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { ConfigError, loadConfig } from '../../../src/server/config.js';
import { createMcpRouter } from '../../../src/server/routes/mcp.js';
import {
  createTunnusJwtVerifier,
  tunnusGrantId,
  verifyTunnusJwt,
} from '../../../src/server/oauth/tunnus.js';

const BASE_URL = 'https://sigma.example.org';
const ISSUER = 'https://tunnus.example.org';
const AUDIENCE = `${BASE_URL}/mcp`;

function makeRsaKey(kid = 'key-1') {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' };
  return { privateKey, jwk };
}

function signJwt(payload, privateKey, header = { alg: 'RS256', typ: 'JWT', kid: 'key-1' }) {
  const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const body = `${enc(header)}.${enc(payload)}`;
  const sig = cryptoSign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
  return `${body}.${sig}`;
}

function baseClaims(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: ISSUER,
    aud: AUDIENCE,
    sub: 'anon:550e8400-e29b-41d4-a716-446655440000',
    client_id: 'public-mcp',
    scope: 'openid mcp offline_access',
    anonymous: true,
    amr: ['anonymous'],
    iat: now - 10,
    exp: now + 3600,
    ...overrides,
  };
}

describe('MCP Tunnus OAuth configuration', () => {
  const baseProd = {
    NODE_ENV: 'production',
    BASE_URL,
    DATABASE_URL: 'postgres://sigma:secret@db.internal:5432/sigma',
    SESSION_SECRET: 'x'.repeat(40),
    AUTH_MODE: 'oidc',
    OIDC_ISSUER: `${ISSUER}/`,
    OIDC_CLIENT_ID: 'sigma',
    OIDC_CLIENT_SECRET: 'client-secret',
  };

  it('defaults mcp.oauthIssuer to OIDC_ISSUER with trailing slash stripped', () => {
    const config = loadConfig(baseProd);
    assert.equal(config.mcp.oauthIssuer, ISSUER);
  });

  it('allows MCP_OAUTH_ISSUER to override OIDC_ISSUER or be used in dev mode', () => {
    const config = loadConfig({
      NODE_ENV: 'development',
      DATABASE_URL: 'postgres://sigma:secret@localhost:5432/sigma_dev',
      AUTH_MODE: 'dev',
      MCP_OAUTH_ISSUER: 'http://127.0.0.1:4100/',
    });
    assert.equal(config.mcp.oauthIssuer, 'http://127.0.0.1:4100');
  });

  it('rejects non-https MCP_OAUTH_ISSUER in production and malformed URLs', () => {
    assert.throws(
      () => loadConfig({ ...baseProd, MCP_OAUTH_ISSUER: 'http://tunnus.internal' }),
      (err) =>
        err instanceof ConfigError && err.problems.some((p) => p.includes('MCP_OAUTH_ISSUER')),
    );
    assert.throws(
      () => loadConfig({ ...baseProd, MCP_OAUTH_ISSUER: 'not-a-url' }),
      (err) =>
        err instanceof ConfigError && err.problems.some((p) => p.includes('MCP_OAUTH_ISSUER')),
    );
  });
});

describe('Tunnus JWT verification for MCP', () => {
  const { privateKey, jwk } = makeRsaKey('k1');
  const getJwks = async () => ({ keys: [jwk] });

  it('accepts a Tunnus anonymous login JWT and marks anonymous: true', async () => {
    const token = signJwt(baseClaims(), privateKey, { alg: 'RS256', typ: 'JWT', kid: 'k1' });
    const result = await verifyTunnusJwt({
      token,
      issuer: ISSUER,
      audience: AUDIENCE,
      getJwks,
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.sub, 'anon:550e8400-e29b-41d4-a716-446655440000');
    assert.equal(result.clientId, 'public-mcp');
    assert.equal(result.anonymous, true);
  });

  it('accepts an array audience and non-anonymous Tunnus JWT', async () => {
    const token = signJwt(
      baseClaims({
        sub: 'user-123',
        aud: ['https://other.example.org/mcp', AUDIENCE],
        anonymous: undefined,
        amr: ['pwd'],
      }),
      privateKey,
      { alg: 'RS256', typ: 'JWT', kid: 'k1' },
    );
    const result = await verifyTunnusJwt({
      token,
      issuer: ISSUER,
      audience: AUDIENCE,
      getJwks,
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.anonymous, false);
    assert.equal(result.sub, 'user-123');
  });

  it('rejects expired, wrong-issuer, wrong-audience, missing-scope, and bad-signature tokens', async () => {
    const now = Math.floor(Date.now() / 1000);
    const cases = [
      ['expired', baseClaims({ exp: now - 5 })],
      ['bad_issuer', baseClaims({ iss: 'https://evil.example.org' })],
      ['bad_audience', baseClaims({ aud: 'https://other.example.org/mcp' })],
      ['missing_scope', baseClaims({ scope: 'openid profile' })],
      ['missing_sub', baseClaims({ sub: '' })],
      ['missing_client_id', baseClaims({ client_id: '' })],
    ];
    for (const [expectedReason, claims] of cases) {
      const token = signJwt(claims, privateKey, { alg: 'RS256', typ: 'JWT', kid: 'k1' });
      const res = await verifyTunnusJwt({ token, issuer: ISSUER, audience: AUDIENCE, getJwks });
      assert.equal(res.ok, false, expectedReason);
      if (!res.ok) assert.equal(res.reason, expectedReason);
    }

    const other = makeRsaKey('k1');
    const forged = signJwt(baseClaims(), other.privateKey, { alg: 'RS256', typ: 'JWT', kid: 'k1' });
    const badSig = await verifyTunnusJwt({
      token: forged,
      issuer: ISSUER,
      audience: AUDIENCE,
      getJwks,
    });
    assert.deepEqual(badSig, { ok: false, reason: 'bad_signature' });
  });

  it('refreshes JWKS on unknown kid and discovers jwks_uri from openid-configuration', async () => {
    const k2 = makeRsaKey('k2');
    let jwksCalls = 0;
    const fetchImpl = async (url) => {
      if (url === `${ISSUER}/.well-known/openid-configuration`) {
        return new Response(JSON.stringify({ jwks_uri: `${ISSUER}/custom-jwks` }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === `${ISSUER}/custom-jwks`) {
        jwksCalls++;
        const keys = jwksCalls === 1 ? [jwk] : [jwk, k2.jwk];
        return new Response(JSON.stringify({ keys }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    };

    const verify = createTunnusJwtVerifier({ issuer: ISSUER, audience: AUDIENCE, fetchImpl });
    const t1 = signJwt(baseClaims(), privateKey, { alg: 'RS256', typ: 'JWT', kid: 'k1' });
    assert.equal((await verify(t1)).ok, true);
    assert.equal(jwksCalls, 1);

    // Cached for known kid:
    assert.equal((await verify(t1)).ok, true);
    assert.equal(jwksCalls, 1);

    // Unknown kid triggers refresh:
    const t2 = signJwt(baseClaims(), k2.privateKey, { alg: 'RS256', typ: 'JWT', kid: 'k2' });
    assert.equal((await verify(t2)).ok, true);
    assert.equal(jwksCalls, 2);
  });
});

describe('tunnusGrantId', () => {
  it('produces a stable UUID per (clientId, sub) without exposing sub', () => {
    const sub = 'anon:550e8400-e29b-41d4-a716-446655440000';
    const a = tunnusGrantId('public-mcp', sub);
    const b = tunnusGrantId('public-mcp', sub);
    const c = tunnusGrantId('public-mcp', 'anon:other');
    const d = tunnusGrantId('other-client', sub);
    assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.notEqual(a, d);
  });
});

describe('createMcpRouter in Tunnus OAuth mode', () => {
  const { privateKey, jwk } = makeRsaKey('k1');
  let server;
  let base;
  let revoked = false;
  const insertedClients = [];
  const upsertedGrants = [];

  const fakePool = {
    query: async (sql, params) => {
      if (sql.includes('INSERT INTO mcp_clients')) {
        insertedClients.push(params);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO mcp_grants')) {
        upsertedGrants.push(params);
        return {
          rows: [
            {
              grant_id: params[0],
              client_id: params[1],
              revoked_at: revoked ? new Date() : null,
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
  };

  before(async () => {
    const app = express();
    app.use(express.json());
    await new Promise((resolve, reject) => {
      server = app.listen(0, '127.0.0.1', (err) => {
        if (err) return reject(err);
        base = `http://127.0.0.1:${server.address().port}`;
        app.use(
          createMcpRouter({
            pool: fakePool,
            baseUrl: base,
            secret: 'unused-in-tunnus-mode',
            oauthIssuer: ISSUER,
            verifyToken: createTunnusJwtVerifier({
              issuer: ISSUER,
              audience: `${base}/mcp`,
              fetchJwks: async () => ({ keys: [jwk] }),
            }),
          }),
        );
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('publishes protected resource metadata pointing at Tunnus and omits local OAuth routes', async () => {
    const res = await fetch(`${base}/.well-known/oauth-protected-resource/mcp`);
    assert.equal(res.status, 200);
    const meta = await res.json();
    assert.equal(meta.resource, `${base}/mcp`);
    assert.deepEqual(meta.authorization_servers, [ISSUER]);

    const asRes = await fetch(`${base}/.well-known/oauth-authorization-server`);
    assert.equal(asRes.status, 404);

    const dcrRes = await fetch(`${base}/oauth/register`, { method: 'POST' });
    assert.equal(dcrRes.status, 404);
  });

  it('accepts a valid Tunnus anonymous JWT on /mcp and rejects revoked grants with 401', async () => {
    const token = signJwt(baseClaims({ aud: `${base}/mcp` }), privateKey, {
      alg: 'RS256',
      typ: 'JWT',
      kid: 'k1',
    });

    revoked = false;
    const okRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test', version: '1.0' },
        },
      }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(insertedClients.length, 1);
    assert.equal(insertedClients[0][0], 'public-mcp');
    assert.equal(upsertedGrants.length, 1);
    assert.equal(
      upsertedGrants[0][0],
      tunnusGrantId('public-mcp', 'anon:550e8400-e29b-41d4-a716-446655440000'),
    );

    revoked = true;
    const revokedRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: '{}',
    });
    assert.equal(revokedRes.status, 401);
    assert.match(revokedRes.headers.get('www-authenticate'), /error="invalid_token"/);
  });

  it('allows unauthenticated initialize and tools/list while rejecting unauthenticated tools/call with 401', async () => {
    const initRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'gateway-discovery', version: '1.0' },
        },
      }),
    });
    assert.equal(initRes.status, 200);

    const listRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      }),
    });
    assert.equal(listRes.status, 200);
    const listText = await listRes.text();
    assert.match(listText, /search_graves/);

    const callRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'list_tenants', arguments: {} },
      }),
    });
    assert.equal(callRes.status, 401);
    assert.match(callRes.headers.get('www-authenticate'), /resource_metadata="/);
  });

  it('does not return 401 for unauthenticated server/discover, but still 401s tools/call', async () => {
    const discoverRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: {} }),
    });
    assert.notEqual(discoverRes.status, 401);

    const callRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'list_tenants', arguments: {} },
      }),
    });
    assert.equal(callRes.status, 401);
  });
});

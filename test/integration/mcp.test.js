// The public MCP server end to end: registration, consent, PKCE token, the MCP
// SDK client over Streamable HTTP, tenant enablement and blocks, refresh
// rotation and reuse detection, revocation, and the tenant host map route.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { withTenant } from '../../src/server/db/withTenant.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const REDIRECT = 'http://127.0.0.1:9/callback';
const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');

/** @returns {{ verifier: string, challenge: string }} */
function pkcePair() {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/** Runs the consent flow and returns the token response. */
async function authorize(base, clientId, pkce) {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: pkce.challenge,
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: `${base}/mcp`,
  });
  const page = await fetch(`${base}/oauth/authorize?${params}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  const oauth = /name="oauth" value="([^"]+)"/.exec(html)[1];
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)[1];
  assert.match(
    page.headers.get('content-security-policy'),
    /form-action 'self' http:\/\/127\.0\.0\.1:9/,
  );

  const decision = await fetch(`${base}/oauth/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base },
    body: new URLSearchParams({ oauth, csrf, action: 'approve', accept: 'on' }),
    redirect: 'manual',
  });
  assert.equal(decision.status, 302);
  const location = new URL(decision.headers.get('location'));
  assert.equal(location.searchParams.get('state'), 'xyz');
  assert.equal(location.searchParams.get('iss'), base);

  const token = await fetch(`${base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: location.searchParams.get('code'),
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: pkce.verifier,
    }),
  });
  assert.equal(token.status, 200);
  assert.equal(token.headers.get('cache-control'), 'no-store');
  return token.json();
}

/** Connects the MCP SDK client with a bearer token. */
async function connect(base, accessToken) {
  const client = new Client({ name: 'sigma-test-client', version: '0.0.1' });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
  });
  await client.connect(transport);
  return client;
}

describe('public MCP server (P12c)', () => {
  let app;
  let owner;
  let base;
  const s = suffix();
  const slug = `mcp-${s}`;
  const off = `off-${s}`;
  const host = `kartta-${s}.example.test`;
  let tenant;
  let tenantOff;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp({ env: { AUTH_MODE: 'dev' } });
    base = app.base;
    ({ tenant } = await makeTenant(app.pool, slug, ['north', 'south']));
    ({ tenant: tenantOff } = await makeTenant(app.pool, off, ['north']));
    await owner.query('UPDATE tenants SET mcp_enabled = true, public_base_url = $2 WHERE id = $1', [
      tenant.id,
      `https://${host}`,
    ]);
    await owner.query('UPDATE tenants SET mcp_enabled = false WHERE id = $1', [tenantOff.id]);

    const graveyards = await withTenant(app.pool, tenant.id, (client) =>
      client.query('SELECT id, slug FROM graveyards ORDER BY sort'),
    );
    const northId = graveyards.rows.find((row) => row.slug === 'north').id;
    await withTenant(app.pool, tenant.id, async (client) => {
      await client.query(
        `INSERT INTO map_versions (tenant_id, graveyard_id, version_no, svg, sha256, created_by)
         VALUES ($1, $2, 1, '<svg/>', $3, 'tester')`,
        [tenant.id, northId, sha256Hex('map')],
      );
      for (let i = 1; i <= 12; i++) {
        await client.query(
          `INSERT INTO graves (tenant_id, graveyard_id, grave_code, section, line, place, name, status)
           VALUES ($1, $2, $3, 'II', $4, $4, $5, 'active')`,
          [tenant.id, northId, `II.1.${i}`, i, `Aino Testinen ${String(i).padStart(2, '0')}`],
        );
      }
      await client.query(
        `INSERT INTO denied_codes (tenant_id, graveyard_id, grave_code, created_by)
         VALUES ($1, $2, 'II.1.5', 'tester')`,
        [tenant.id, northId],
      );
    });
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  it('answers /mcp without a token with 401 and the resource metadata challenge', async () => {
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 401);
    assert.match(
      response.headers.get('www-authenticate'),
      /resource_metadata=".*\/\.well-known\/oauth-protected-resource\/mcp"/,
    );
  });

  it('publishes the discovery documents at the root and path-inserted URLs', async () => {
    const protectedResource = await (
      await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)
    ).json();
    assert.equal(protectedResource.resource, `${base}/mcp`);
    const server = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    assert.deepEqual(server.token_endpoint_auth_methods_supported, ['none']);
    assert.deepEqual(server.code_challenge_methods_supported, ['S256']);
  });

  it('registers a client dynamically and refuses non-public auth methods', async () => {
    const refused = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: 'client_secret_basic',
      }),
    });
    assert.equal(refused.status, 400);
    const created = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: 'Testi' }),
    });
    assert.equal(created.status, 201);
    const client = await created.json();
    assert.match(client.client_id, /^urn:sigma:client:/);
    assert.equal(client.token_endpoint_auth_method, 'none');
  });

  let tokens;
  let clientId;
  it('runs consent, PKCE and the token exchange, rejecting a wrong verifier', async () => {
    const registered = await (
      await fetch(`${base}/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: 'Testi' }),
      })
    ).json();
    clientId = registered.client_id;
    const pkce = pkcePair();
    tokens = await authorize(base, clientId, pkce);
    assert.ok(tokens.access_token && tokens.refresh_token);

    const wrong = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: 'nope',
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_verifier: pkce.verifier,
      }),
    });
    assert.equal(wrong.status, 400);
  });

  it('refuses a consent page without the terms accepted', async () => {
    const pkce = pkcePair();
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
    });
    const html = await (await fetch(`${base}/oauth/authorize?${params}`)).text();
    const oauth = /name="oauth" value="([^"]+)"/.exec(html)[1];
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)[1];
    const response = await fetch(`${base}/oauth/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base },
      body: new URLSearchParams({ oauth, csrf, action: 'approve' }),
      redirect: 'manual',
    });
    assert.equal(response.status, 400);
  });

  it('lists only enabled tenants, lists published graveyards, and searches with 10 per page', async () => {
    const client = await connect(base, tokens.access_token);
    try {
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      assert.deepEqual(names.sort(), ['list_graveyards', 'list_tenants', 'search_graves']);

      const tenants = (await client.callTool({ name: 'list_tenants', arguments: {} }))
        .structuredContent.tenants;
      assert.ok(tenants.some((row) => row.tenant === slug));
      assert.ok(!tenants.some((row) => row.tenant === off));

      const graveyards = (
        await client.callTool({ name: 'list_graveyards', arguments: { tenant: slug } })
      ).structuredContent.graveyards;
      assert.deepEqual(
        graveyards.map((row) => row.graveyard),
        ['north'],
      );

      const resource = await client.readResource({ uri: `sigma://tenants/${slug}/graveyards` });
      assert.match(resource.contents[0].text, /"graveyard":"north"/);

      const firstCall = await client.callTool({
        name: 'search_graves',
        arguments: { tenant: slug, graveyard: 'north', name: 'Aino' },
      });
      assert.equal(firstCall.isError, undefined, firstCall.content?.[0]?.text);
      const first = firstCall.structuredContent;
      assert.equal(first.results.length, 10);
      assert.ok(first.next_cursor);
      assert.equal(first.notice.tdm_reservation, 1);
      for (const row of first.results) {
        assert.deepEqual(Object.keys(row).sort(), [
          'birth',
          'death',
          'grave_code',
          'map_url',
          'name',
        ]);
        assert.ok(row.map_url.startsWith(`https://${host}/m/north?code=`));
      }
      assert.ok(!first.results.some((row) => row.grave_code === 'II.1.5'), 'denied grave excluded');

      const second = (
        await client.callTool({
          name: 'search_graves',
          arguments: { tenant: slug, graveyard: 'north', name: 'Aino', cursor: first.next_cursor },
        })
      ).structuredContent;
      assert.equal(second.results.length, 1);
      assert.equal(second.next_cursor, null);

      const bySection = (
        await client.callTool({
          name: 'search_graves',
          arguments: { tenant: slug, graveyard: 'north', name: 'Aino', section: 'III' },
        })
      ).structuredContent;
      assert.equal(bySection.results.length, 0);

      const unpublished = await client.callTool({
        name: 'search_graves',
        arguments: { tenant: slug, graveyard: 'south', name: 'Aino' },
      });
      assert.equal(unpublished.isError, true);
      const disabled = await client.callTool({
        name: 'search_graves',
        arguments: { tenant: off, graveyard: 'north', name: 'Aino' },
      });
      assert.equal(disabled.isError, true);
      assert.doesNotMatch(disabled.content[0].text, /stack|Error:/);
    } finally {
      await client.close();
    }
  });

  it('says why a list is empty', async () => {
    const client = await connect(base, tokens.access_token);
    const call = async (name, args = {}) =>
      (await client.callTool({ name, arguments: args })).structuredContent;
    const { rows } = await owner.query('SELECT id FROM tenants WHERE mcp_enabled');
    try {
      assert.equal((await call('list_tenants')).note, undefined);
      await owner.query('UPDATE tenants SET mcp_enabled = false');
      const none = await call('list_tenants');
      assert.deepEqual(none.tenants, []);
      assert.match(none.note, /MCP-haku/);
      await owner.query('UPDATE tenants SET mcp_enabled = true WHERE id = $1', [tenantOff.id]);
      const unpublished = await call('list_graveyards', { tenant: off });
      assert.deepEqual(unpublished.graveyards, []);
      assert.match(unpublished.note, /published/);
    } finally {
      await owner.query('UPDATE tenants SET mcp_enabled = (id = ANY($1))', [rows.map((r) => r.id)]);
      await client.close();
    }
  });

  it('blocks one grant for one tenant only, through the tenant admin API', async () => {
    const grant = await owner.query(
      'SELECT id FROM mcp_grants WHERE client_id = $1 AND revoked_at IS NULL',
      [clientId],
    );
    const grantId = grant.rows[0].id;
    const cookie = await cookieFor(app.config, app.pool, {
      sub: `mcp-admin-${s}`,
      groupRights: { [slug]: ['admin'] },
    });
    const admin = (method, path) =>
      fetch(`${base}/api/admin/t/${slug}/mcp/grants${path}`, {
        method,
        headers: { cookie, origin: base },
      });

    assert.equal((await admin('PUT', `/${grantId}/block`)).status, 204);
    const listed = await (await admin('GET', '')).json();
    assert.equal(listed.grants.find((row) => row.grant_id === grantId).blocked, true);

    const client = await connect(base, tokens.access_token);
    try {
      const blocked = await client.callTool({
        name: 'search_graves',
        arguments: { tenant: slug, graveyard: 'north', name: 'Aino' },
      });
      assert.equal(blocked.isError, true);
      const tenants = (await client.callTool({ name: 'list_tenants', arguments: {} }))
        .structuredContent.tenants;
      assert.ok(!tenants.some((row) => row.tenant === slug));
    } finally {
      await client.close();
    }

    assert.equal((await admin('DELETE', `/${grantId}/block`)).status, 204);
    const again = await connect(base, tokens.access_token);
    try {
      const ok = await again.callTool({
        name: 'search_graves',
        arguments: { tenant: slug, graveyard: 'north', name: 'Aino' },
      });
      assert.equal(ok.isError, undefined);
    } finally {
      await again.close();
    }
  });

  it('rotates refresh tokens, revokes the grant on reuse, and revocation stops the access token', async () => {
    const rotated = await (
      await fetch(`${base}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: tokens.refresh_token,
          client_id: clientId,
        }),
      })
    ).json();
    assert.ok(rotated.access_token);
    const reused = await fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: clientId,
      }),
    });
    assert.equal(reused.status, 400);
    const stale = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${rotated.access_token}`,
        'content-type': 'application/json',
      },
      body: '{}',
    });
    assert.equal(stale.status, 401);
  });

  it('keeps the database free of IP, user agent and other personal columns', async () => {
    const { rows } = await owner.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name LIKE 'mcp\\_%'`,
    );
    const names = rows.map((row) => row.column_name);
    assert.ok(names.length > 0);
    assert.ok(
      !names.some((name) => /ip|agent|email|name_of|phone/i.test(name) && name !== 'client_name'),
    );
  });

  it('serves the tenant map on its own host at /m/<graveyard>', async () => {
    // fetch() does not let code set Host, so the request goes through node:http.
    const { port } = new URL(base);
    const get = (requestHost) =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          { host: '127.0.0.1', port, path: '/m/north', headers: { host: requestHost } },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.on('error', reject);
        req.end();
      });
    assert.notEqual(await get(host), 404);
    assert.equal(await get('nowhere.example.test'), 404);
  });

  it('lists every grant to platform admins only, and a revoke stops the access token', async () => {
    const platform = await cookieFor(app.config, app.pool, {
      sub: `platform-${s}`,
      platformAdmin: true,
    });
    const tenantAdmin = await cookieFor(app.config, app.pool, {
      sub: `t-admin-${s}`,
      groupRights: { [slug]: ['admin'] },
    });
    const list = (cookie) =>
      fetch(`${base}/api/admin/mcp/grants`, { headers: { cookie, origin: base } });

    assert.equal((await list(tenantAdmin)).status, 403);
    const registered = await (
      await fetch(`${base}/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: 'Revoke me' }),
      })
    ).json();
    const fresh = await authorize(base, registered.client_id, pkcePair());
    const listed = await (await list(platform)).json();
    const grant = listed.grants.find((row) => row.client_name === 'Revoke me');
    assert.ok(grant && grant.revoked_at === null, 'the new active grant is listed');

    const revoked = await fetch(`${base}/api/admin/mcp/grants/${grant.grant_id}/revoke`, {
      method: 'POST',
      headers: { cookie: tenantAdmin, origin: base },
    });
    assert.equal(revoked.status, 403);
    const done = await fetch(`${base}/api/admin/mcp/grants/${grant.grant_id}/revoke`, {
      method: 'POST',
      headers: { cookie: platform, origin: base },
    });
    assert.equal(done.status, 204);

    const stale = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${fresh.access_token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: '{}',
    });
    assert.equal(stale.status, 401);
  });
});

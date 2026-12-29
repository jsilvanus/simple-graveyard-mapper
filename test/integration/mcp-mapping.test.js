// Mapping over MCP end to end: a local issuer with its own keys, signed tokens, the MCP
// SDK client over Streamable HTTP, a real run and the editor's view of it.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { Writable } from 'node:stream';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import sharp from 'sharp';
import { createLogger } from '../../src/server/logger.js';
import { createStorage } from '../../src/server/storage/index.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const MAPPING_TOOLS = [
  'mapping_cancel_run',
  'mapping_get_image',
  'mapping_list_areas',
  'mapping_run_status',
  'mapping_start_run',
  'mapping_submit_rows',
];
const SEARCH_TOOLS = ['list_graveyards', 'list_tenants', 'search_graves'];
const REFUSED =
  'This graveyard is not available for mapping. Use the tenant and graveyard ids that ' +
  'mapping_list_areas without arguments returns (lowercase, not the display name); a graveyard ' +
  'missing there needs MCP on for the parish and the map right for this account.';
const AI_OFF = 'AI mapping is not switched on for this parish.';
const NOT_FOUND = 'Run not found, ended or expired.';

/** A local token issuer: discovery, keys and signed RS256 tokens. */
async function startIssuer() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
  let url;
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/.well-known/openid-configuration') {
      return res.end(JSON.stringify({ issuer: url, jwks_uri: `${url}/jwks` }));
    }
    if (req.url === '/jwks') return res.end(JSON.stringify({ keys: [jwk] }));
    res.statusCode = 404;
    return res.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
  const segment = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return {
    url,
    token(claims) {
      const body = `${segment({ alg: 'RS256', kid: 'k1' })}.${segment({
        iss: url,
        client_id: 'test-client',
        scope: 'openid groups mcp',
        exp: Math.floor(Date.now() / 1000) + 600,
        ...claims,
      })}`;
      return `${body}.${sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe('grave-row mapping over MCP', () => {
  const s = suffix();
  const slug = `map-${s}`;
  const other = `map-other-${s}`;
  const group = (right, tenantSlug = slug) => `parish/${tenantSlug}/sigma-${right}`;
  const logged = [];
  /** Every tool result text, to check that nothing private is in any of them. */
  const results = [];
  let issuer;
  let app;
  let owner;
  let base;
  let tenant;
  let storage;
  let cookie;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    issuer = await startIssuer();
    const sink = new Writable({
      write(chunk, _enc, done) {
        logged.push(String(chunk));
        done();
      },
    });
    app = await startApp({
      env: {
        AUTH_MODE: 'oidc',
        OIDC_ISSUER: issuer.url,
        OIDC_CLIENT_ID: 'sigma-web',
        OIDC_CLIENT_SECRET: 'test-secret',
      },
      logger: createLogger('info', sink),
    });
    base = app.base;
    storage = createStorage(app.config.storage);
    ({ tenant } = await makeTenant(app.pool, slug, ['north', 'south', 'wide', 'bare', 'lost']));
    await makeTenant(app.pool, other, ['north']);
    await owner.query(
      'UPDATE tenants SET mcp_enabled = true, ai_mapping_enabled = true WHERE slug = ANY($1)',
      [[slug, other]],
    );
    cookie = await cookieFor(app.config, app.pool, {
      sub: `web-${s}`,
      groupRights: { [slug]: ['view', 'map'] },
    });
    // Two crops, both with content; one crop, blank; far too many crops; file not stored.
    await setMap('north', await addBackground('north', 1500, 600, 0));
    await setMap('south', await addBackground('south', 300, 300, 255));
    await setMap('wide', await addBackground('wide', 60000, 1092, 0));
    await setMap('lost', await addBackground('lost', 500, 500, 0, { store: false }));
    await setMap('bare', null);
  });

  after(async () => {
    await app?.close();
    await issuer?.close();
    await owner?.end();
  });

  const graveyardId = (name) =>
    owner
      .query('SELECT id FROM graveyards WHERE tenant_id = $1 AND slug = $2', [tenant.id, name])
      .then((res) => res.rows[0].id);

  async function addBackground(name, width, height, value, { store = true } = {}) {
    const buffer = store
      ? await sharp(Buffer.alloc(width * height, value), {
          raw: { width, height, channels: 1 },
        })
          .png()
          .toBuffer()
      : Buffer.from(randomUUID());
    const sha = createHash('sha256').update(buffer).digest('hex');
    const id = await graveyardId(name);
    const key = `${tenant.id}/${id}/${sha}`;
    if (store) await storage.put(key, buffer, 'image/png');
    const { rows } = await owner.query(
      `INSERT INTO assets (tenant_id, graveyard_id, kind, storage_key, mime, bytes, sha256,
                           width, height, created_by)
       VALUES ($1, $2, 'background', $3, 'image/png', $4, $5, $6, $7, 'tester') RETURNING id`,
      [tenant.id, id, key, buffer.length, sha, width, height],
    );
    return { id: rows[0].id, width, height };
  }

  /** A working copy with section A over the whole background and one known row. */
  async function setMap(name, background) {
    const { width = 500, height = 500 } = background ?? {};
    const layer = background ? `<g data-layer="background" data-asset="${background.id}"/>` : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" data-sigma-schema="1">
  ${layer}
  <g data-layer="sections"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 ${width},0 ${width},${height} 0,${height}"/></g>
  <g data-layer="lines"><polygon id="l-A-1" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="0" data-end="2" data-grave-count="3" points="10,10 90,10 90,30 10,30"/></g>
</svg>`;
    await owner.query(
      `INSERT INTO map_working_copies (graveyard_id, tenant_id, svg, updated_by)
       VALUES ($1, $2, $3, 'tester')`,
      [await graveyardId(name), tenant.id, svg],
    );
  }

  /** An MCP client for a caller: claims of a person, or of an agent. */
  async function connect(claims) {
    const client = new Client({ name: 'sigma-test-client', version: '0.0.1' });
    const headers = claims
      ? { authorization: `Bearer ${issuer.token({ aud: `${base}/mcp`, ...claims })}` }
      : {};
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers } }),
    );
    return client;
  }

  const person = (name, groups = [group('map')]) =>
    connect({ sub: `${name}-${s}`, ...(groups ? { groups } : {}) });
  const agent = (name, groups = [group('map')]) =>
    connect({
      sub: `${name}-${s}`,
      groups,
      account_type: 'agent',
      agent_owner: { sub: `owner-${s}` },
    });

  const toolNames = async (client) => (await client.listTools()).tools.map((t) => t.name).sort();

  async function call(client, name, args) {
    const res = await client.callTool({ name, arguments: args });
    const text = res.content[0].text;
    results.push(text);
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { ...res, text, json };
  }

  const at = (graveyard = 'north', tenantSlug = slug) => ({ tenant: tenantSlug, graveyard });

  async function start(client, graveyard = 'north') {
    const res = await call(client, 'mapping_start_run', { ...at(graveyard), section: 'A' });
    assert.ok(!res.isError, res.text);
    return res.json;
  }

  const cancel = (client, runId, graveyard = 'north') =>
    call(client, 'mapping_cancel_run', { ...at(graveyard), run_id: runId });

  const boxRow = (x0, y0, x1, y1) => ({
    corners: [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ],
    graves: 8,
    label: '13',
    number_low: 1,
    number_high: 8,
    first_grave: 'left',
    certainty: 'high',
    cut_off: false,
  });

  async function workingSvg(graveyard = 'north') {
    const { rows } = await owner.query(
      'SELECT svg FROM map_working_copies WHERE graveyard_id = $1',
      [await graveyardId(graveyard)],
    );
    return rows[0].svg;
  }

  describe('tool list', () => {
    it('lists the mapping tools without a token and to mappers only', async () => {
      const all = [...SEARCH_TOOLS, ...MAPPING_TOOLS].sort();
      assert.deepEqual(await toolNames(await connect(null)), all);
      assert.deepEqual(await toolNames(await person('lister')), all);
      assert.deepEqual(await toolNames(await agent('bot-lister')), all);
      assert.deepEqual(await toolNames(await person('viewer', [group('view')])), SEARCH_TOOLS);
      assert.deepEqual(await toolNames(await person('nogroups', null)), SEARCH_TOOLS);
      assert.deepEqual(await toolNames(await agent('bot-viewer', [group('view')])), SEARCH_TOOLS);
      assert.deepEqual(
        await toolNames(await connect({ sub: 'anon:1', anonymous: true, groups: [group('map')] })),
        SEARCH_TOOLS,
      );
    });

    it('has annotations, short descriptions and no tuple schemas', async () => {
      const { tools } = await (await person('schema')).listTools();
      for (const tool of tools.filter((t) => t.name.startsWith('mapping_'))) {
        assert.ok(tool.description.length <= 900, tool.name);
        assert.equal(tool.annotations.destructiveHint, false);
        assert.equal(tool.annotations.openWorldHint, false);
        assert.equal(typeof tool.annotations.readOnlyHint, 'boolean');
        const walk = (node) => {
          if (!node || typeof node !== 'object') return;
          assert.ok(!Array.isArray(node.items), `${tool.name} has a tuple`);
          Object.values(node).forEach(walk);
        };
        walk(tool.inputSchema);
      }
    });
  });

  describe('a whole run', () => {
    it('runs in stages and changes nothing on the map', async () => {
      const client = await person('runner');
      const before = await workingSvg();
      const listed = await call(client, 'mapping_list_areas', {});
      assert.ok(listed.json.graveyards.some((g) => g.graveyard === 'north'));
      assert.ok(!listed.json.graveyards.some((g) => g.tenant === other));
      const areas = await call(client, 'mapping_list_areas', at());
      assert.deepEqual(areas.json, { sections: ['A'], background: true, running_run: null });

      const run = await start(client);
      // Staged: the first images are find images at half size, and the total is an estimate.
      assert.equal(run.stage, 'find');
      assert.equal(run.total_is_estimate, true);
      assert.match(run.instructions, /mapping_submit_rows/);
      assert.doesNotMatch(run.instructions, /curl|sgm_|\/api\/agent|Pillow|ImageMagick/);

      const image = await client.callTool({
        name: 'mapping_get_image',
        arguments: { ...at(), run_id: run.run_id, image: 0 },
      });
      const { data, mimeType } = image.content[1];
      const meta = await sharp(Buffer.from(data, 'base64')).metadata();
      assert.equal(`image/${meta.format}`, mimeType);
      assert.deepEqual([meta.width, meta.height], [750, 300]);
      assert.ok(Buffer.from(data, 'base64').length <= 90_000);

      const found = await call(client, 'mapping_submit_rows', {
        ...at(),
        run_id: run.run_id,
        image: 0,
        rows: [boxRow(100, 100, 500, 140)],
      });
      assert.equal(found.json.stage, 'read');
      assert.equal(found.json.finished, false);
      assert.equal(typeof found.json.next, 'number');

      // A repeated answer for an image that has one changes nothing.
      const repeat = await call(client, 'mapping_submit_rows', {
        ...at(),
        run_id: run.run_id,
        image: 0,
        rows: [],
      });
      assert.equal(repeat.json.unchanged, true);
      assert.equal(repeat.json.stage, found.json.stage);

      // Every later image is answered with no rows. The run must then finish by itself.
      let answer = found.json;
      for (let k = 0; !answer.finished && k < 60; k += 1) {
        answer = (
          await call(client, 'mapping_submit_rows', {
            ...at(),
            run_id: run.run_id,
            image: answer.next,
            rows: [],
          })
        ).json;
      }
      assert.equal(answer.finished, true);
      assert.equal(answer.editor_url, `${base}/admin/#/t/${slug}/g/north/map`);

      const web = await fetch(`${base}/api/admin/t/${slug}/g/north/ai-mapping/runs/${run.run_id}`, {
        headers: { cookie },
      });
      const body = await web.json();
      assert.equal(body.run.status, 'done');
      assert.deepEqual(body.run.suggestions, []);
      assert.equal(await workingSvg(), before);

      const done = await call(client, 'mapping_run_status', { ...at(), run_id: run.run_id });
      assert.equal(done.json.finished, true);
      const late = await call(client, 'mapping_submit_rows', {
        ...at(),
        run_id: run.run_id,
        image: 0,
        rows: [],
      });
      // A retried answer for an image already stored gets that answer back, unchanged.
      assert.equal(late.json.unchanged, true);
      assert.equal(late.json.finished, true);
      // A new answer on a finished run is refused.
      const fresh = await call(client, 'mapping_submit_rows', {
        ...at(),
        run_id: run.run_id,
        image: 99,
        rows: [],
      });
      assert.match(fresh.text, /finished|no image/);
    });
  });

  describe('rights', () => {
    const areas = async (client, graveyard, tenantSlug) =>
      call(client, 'mapping_list_areas', at(graveyard, tenantSlug));

    it('follows the map right of the editor', async () => {
      assert.ok(!(await areas(await person('admin', [group('admin')]))).isError);
      const yard = await person('yard', [`parish/${slug}/sigma-north:map`]);
      assert.ok(!(await areas(yard, 'north')).isError);
      assert.equal((await areas(yard, 'south')).text, REFUSED);
      assert.equal((await areas(yard, 'north', other)).text, REFUSED);
      assert.equal((await areas(yard, 'nothing')).text, REFUSED);
      assert.equal((await areas(yard, 'North')).text, REFUSED);
      assert.equal((await areas(yard, 'north', 'no-such-parish')).text, REFUSED);
    });

    it('takes a database grant for a person, not for an agent', async () => {
      for (const name of ['granted', 'bot-granted']) {
        await owner.query(
          `INSERT INTO graveyard_grants (tenant_id, graveyard_id, user_sub, rights)
           VALUES ($1, $2, $3, '{map}')`,
          [tenant.id, await graveyardId('north'), `${name}-${s}`],
        );
      }
      const granted = await person('granted', []);
      assert.ok(!(await areas(granted)).isError);
      assert.equal((await areas(granted, 'south')).text, REFUSED);
      const bot = await agent('bot-granted', []);
      assert.deepEqual(await toolNames(bot), SEARCH_TOOLS);
      // Without a groups claim not even a grant counts.
      assert.deepEqual(await toolNames(await person('granted', null)), SEARCH_TOOLS);
    });

    it('gives an agent no database grant beside its own group', async () => {
      await owner.query(
        `INSERT INTO graveyard_grants (tenant_id, graveyard_id, user_sub, rights)
         VALUES ($1, $2, $3, '{map}')`,
        [tenant.id, await graveyardId('south'), `bot-half-${s}`],
      );
      const bot = await agent('bot-half', [`parish/${slug}/sigma-north:map`]);
      assert.ok((await toolNames(bot)).includes('mapping_start_run'));
      assert.ok(!(await areas(bot, 'north')).isError);
      assert.equal((await areas(bot, 'south')).text, REFUSED);
      const listed = await call(bot, 'mapping_list_areas', {});
      assert.deepEqual(
        listed.json.graveyards.map((g) => g.graveyard),
        ['north'],
      );
    });

    it('lets an agent with the map group run, for one graveyard or all', async () => {
      const bot = await agent('bot-yard', [`parish/${slug}/sigma-north:map`]);
      const run = await start(bot);
      assert.ok(!(await cancel(bot, run.run_id)).isError);
      const { rows } = await owner.query(
        `SELECT after FROM audit_events
          WHERE actor_sub = $1 AND action = 'ai.mapping.start'`,
        [`bot-yard-${s}`],
      );
      assert.equal(rows[0].after.via, 'mcp');
      assert.equal(rows[0].after.agent, true);
    });

    it('keeps the runs of an agent, its owner and others apart', async () => {
      const mine = await person('owner');
      const bot = await agent('bot-own');
      const run = await start(mine);
      for (const client of [bot, await person('second')]) {
        const args = { ...at(), run_id: run.run_id };
        const status = await call(client, 'mapping_run_status', args);
        const image = await call(client, 'mapping_get_image', { ...args, image: 0 });
        const submit = await call(client, 'mapping_submit_rows', { ...args, image: 0, rows: [] });
        const stop = await cancel(client, run.run_id);
        for (const res of [status, image, submit, stop]) assert.equal(res.text, NOT_FOUND);
        const again = await call(client, 'mapping_start_run', { ...at(), section: 'A' });
        assert.ok(again.isError && !again.text.includes(run.run_id), again.text);
        const listed = await areas(client);
        assert.equal(listed.json.running_run.yours, false);
      }
      const own = await call(mine, 'mapping_start_run', { ...at(), section: 'A' });
      assert.ok(own.text.includes(run.run_id), own.text);
      const elsewhere = await call(mine, 'mapping_run_status', {
        ...at('south'),
        run_id: run.run_id,
      });
      assert.equal(elsewhere.text, NOT_FOUND);
      const stopped = await cancel(mine, run.run_id);
      assert.equal(stopped.json.status, 'cancelled');
      assert.equal((await cancel(mine, run.run_id)).text, NOT_FOUND);
    });

    it('checks again on every call', async () => {
      const client = await person('changing');
      const run = await start(client);
      const args = { ...at(), run_id: run.run_id };
      const status = () => call(client, 'mapping_run_status', args);

      // The right removed: a new token without the group.
      const lower = await person('changing', [group('view')]);
      assert.deepEqual(await toolNames(lower), SEARCH_TOOLS);
      const elsewhere = await person('changing', [`parish/${slug}/sigma-south:map`]);
      assert.equal((await call(elsewhere, 'mapping_run_status', args)).text, REFUSED);

      for (const [column, message] of [
        ['mcp_enabled', REFUSED],
        ['ai_mapping_enabled', AI_OFF],
      ]) {
        await owner.query(`UPDATE tenants SET ${column} = false WHERE id = $1`, [tenant.id]);
        assert.equal((await status()).text, message);
        assert.equal((await cancel(client, run.run_id)).text, message);
        await owner.query(`UPDATE tenants SET ${column} = true WHERE id = $1`, [tenant.id]);
      }

      // Using the tools puts the grant in the parish's list, where it can be blocked.
      const { rows } = await owner.query(
        `SELECT DISTINCT g.id FROM mcp_grants g JOIN mcp_usage u ON u.grant_id = g.id
          WHERE u.tenant_id = $1`,
        [tenant.id],
      );
      assert.ok(rows.length > 0);
      await owner.query(
        `INSERT INTO mcp_tenant_blocks (tenant_id, grant_id)
         SELECT $1, id FROM unnest($2::uuid[]) AS id`,
        [tenant.id, rows.map((row) => row.id)],
      );
      assert.equal((await status()).text, REFUSED);
      await owner.query('DELETE FROM mcp_tenant_blocks WHERE tenant_id = $1', [tenant.id]);

      await owner.query(
        "UPDATE ai_mapping_runs SET agent_key_expires_at = now() - interval '1 minute' WHERE id = $1",
        [run.run_id],
      );
      assert.equal((await status()).text, NOT_FOUND);
    });
  });

  describe('images and limits', () => {
    it('only cancels a run started in the editor with larger images', async () => {
      const { rows } = await owner.query(
        `SELECT id FROM assets WHERE graveyard_id = $1 AND kind = 'background'`,
        [await graveyardId('north')],
      );
      const made = await fetch(`${base}/api/admin/t/${slug}/g/north/ai-mapping/agent-runs`, {
        method: 'POST',
        headers: { cookie, origin: base, 'content-type': 'application/json' },
        body: JSON.stringify({
          source: { kind: 'asset', id: rows[0].id },
          rect: { x: 0, y: 0, width: 1500, height: 600 },
        }),
      });
      assert.equal(made.status, 201);
      const { run } = await made.json();
      // The same person as the web session.
      const client = await person('web');
      const args = { ...at(), run_id: run.id };
      for (const res of [
        await call(client, 'mapping_run_status', args),
        await call(client, 'mapping_get_image', { ...args, image: 0 }),
        await call(client, 'mapping_submit_rows', { ...args, image: 0, rows: [] }),
      ]) {
        assert.match(res.text, /started in the map editor with larger images/);
      }
      const again = await call(client, 'mapping_start_run', { ...at(), section: 'A' });
      assert.match(again.text, /larger images/);
      assert.ok(again.text.includes(run.id));
      assert.equal((await cancel(client, run.id)).json.status, 'cancelled');
    });

    it('records a blank image and sends none', async () => {
      const client = await person('blank');
      const run = await start(client, 'south');
      const res = await call(client, 'mapping_get_image', {
        ...at('south'),
        run_id: run.run_id,
        image: 0,
      });
      assert.equal(res.json.blank, true);
      assert.equal(res.json.image, 0);
      assert.equal(res.json.next, null);
      assert.equal(res.json.finished, true);
      assert.match(res.json.editor_url, /\/map$/);
      assert.equal(res.content.length, 1);
    });

    it('records nothing when the background file is missing', async () => {
      const client = await person('missing');
      const res = await call(client, 'mapping_start_run', { ...at('lost'), section: 'A' });
      assert.ok(res.isError);
      assert.match(res.text, /background image of this section is missing on the server/);
      assert.match(res.text, /Taustakuvat/);
      assert.equal(
        (await call(client, 'mapping_list_areas', at('lost'))).json.active_run ?? null,
        null,
      );
    });

    it('refuses a section that is too large, a map without a background and a bad section', async () => {
      const client = await person('limits');
      const wide = await call(client, 'mapping_start_run', { ...at('wide'), section: 'A' });
      assert.match(wide.text, /too large for an MCP run/);
      const bare = await call(client, 'mapping_start_run', { ...at('bare'), section: 'A' });
      assert.match(bare.text, /^This map has no background image\..*"Taustakuvat"/);
      const none = await call(client, 'mapping_start_run', { ...at(), section: 'Z' });
      assert.match(none.text, /no section with that label/);
    });
  });

  describe('empty answers', () => {
    const list = async (client, args = {}) => (await call(client, 'mapping_list_areas', args)).json;

    it('says that a sign-in without groups has to be made again', async () => {
      const client = await person('no-claim', null);
      const res = await call(client, 'mapping_list_areas', {});
      assert.ok(res.isError);
      assert.match(res.text, /no group memberships.*connect it again/);
    });

    it('says what to switch on, the same whether or not a parish exists', async () => {
      const client = await person('outsider', []);
      const all = await list(client);
      assert.deepEqual(all.graveyards, []);
      assert.match(all.note, /MCP-haku.*map right/);
      assert.deepEqual(await list(client, { tenant: slug }), all);
      assert.deepEqual(await list(client, { tenant: 'no-such-parish' }), all);
      assert.equal(all.note.includes(slug), false);
    });

    it('names the AI switch and a missing background', async () => {
      const client = await person('noted');
      assert.equal((await list(client)).note, undefined);
      assert.match((await list(client, at('bare'))).note, /has no background image/);
      await owner.query('UPDATE tenants SET ai_mapping_enabled = false WHERE slug = $1', [slug]);
      try {
        assert.match((await list(client)).note, /Tekoälykartoitus/);
      } finally {
        await owner.query('UPDATE tenants SET ai_mapping_enabled = true WHERE slug = $1', [slug]);
      }
    });
  });

  it('puts no key, subject or group name in a result or a log line', () => {
    assert.ok(results.length > 20);
    const all = `${results.join('\n')}\n${logged.join('')}`;
    assert.doesNotMatch(all, /sgm_[A-Za-z0-9_-]{43}/);
    assert.ok(!all.includes(`parish/${slug}`));
    assert.ok(!all.includes(`runner-${s}`));
  });
});

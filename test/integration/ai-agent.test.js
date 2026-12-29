import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';
import { createStorage } from '../../src/server/storage/index.js';
import { clearOldAiSuggestions } from '../../src/server/ai/runs.js';
import { hashAgentKey, newAgentKey } from '../../src/server/ai/agent.js';
import { createLogger } from '../../src/server/logger.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const FAKE_KEY = 'sk-ant-integration-fake-000000000000';
const KEY_IN_TEXT = /sgm_[A-Za-z0-9_-]{43}/;
const UNAUTHORIZED = 'The key is not valid for this run';
const DAY_MS = 24 * 60 * 60 * 1000;

/** SHA-256 of a text, as the 64 hex digits the assets table asks for. */
function sha256Of(text) {
  return createHash('sha256').update(text).digest('hex');
}

/** A greyscale PNG of w x h: all black (not blank) or all white (blank). */
async function greyPng(w, h, value) {
  return sharp(Buffer.alloc(w * h, value), { raw: { width: w, height: h, channels: 1 } })
    .png()
    .toBuffer();
}

describe('AI mapping by an agent', () => {
  const s = suffix();
  const slug = `agent-${s}`;
  const slugB = `agent-b-${s}`;
  const noKeySlug = `agent-nokey-${s}`;
  let owner;
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {Awaited<ReturnType<typeof makeTenant>>} */
  let tenant;
  let tenantB;
  let storage;
  const cookies = {};
  const assets = {};
  const runs = {};

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp({
      env: { ANTHROPIC_API_KEY: FAKE_KEY },
      aiReader: { readRows: async () => ({ rows: [], usage: {} }) },
    });
    storage = createStorage(app.config.storage);
    tenant = await makeTenant(app.pool, slug, ['north', 'south']);
    tenantB = await makeTenant(app.pool, slugB, ['north']);
    await owner.query('UPDATE tenants SET ai_mapping_enabled = true WHERE slug = ANY($1)', [
      [slug, slugB],
    ]);
    cookies.mapper = await cookieFor(app.config, app.pool, {
      sub: `mapper-${s}`,
      groupRights: { [slug]: ['view', 'map'] },
    });
    cookies.viewer = await cookieFor(app.config, app.pool, {
      sub: `viewer-${s}`,
      groupRights: { [slug]: ['view'] },
    });
    assets.wide = await addBackground('north', await greyPng(3000, 300, 0));
    assets.wideSouth = await addBackground('south', await greyPng(3000, 300, 0));
    assets.blank = await addBackground('north', await greyPng(300, 300, 255));
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  /** Stores a background and its asset row for a graveyard of the tenant. @returns {Promise<string>} */
  async function addBackground(graveyardSlug, buffer, width, height) {
    const w = width ?? (await sharp(buffer).metadata()).width;
    const h = height ?? (await sharp(buffer).metadata()).height;
    const sha = createHash('sha256').update(buffer).digest('hex');
    const graveyard = tenant.graveyards.find((g) => g.slug === graveyardSlug);
    const key = `${tenant.tenant.id}/${graveyard.id}/${sha}`;
    await storage.put(key, buffer, 'image/png');
    const { rows } = await owner.query(
      `INSERT INTO assets (tenant_id, graveyard_id, kind, storage_key, mime, bytes, sha256,
                           width, height, created_by)
       VALUES ($1, $2, 'background', $3, 'image/png', $4, $5, $6, $7, 'tester')
       RETURNING id`,
      [tenant.tenant.id, graveyard.id, key, buffer.length, sha, w, h],
    );
    return rows[0].id;
  }

  /** An asset row for a background whose file is not in storage. @returns {Promise<string>} */
  async function addMissingBackground(graveyardSlug, width, height) {
    const graveyard = tenant.graveyards.find((g) => g.slug === graveyardSlug);
    const key = `${tenant.tenant.id}/${graveyard.id}/missing-${randomUUID()}`;
    const { rows } = await owner.query(
      `INSERT INTO assets (tenant_id, graveyard_id, kind, storage_key, mime, bytes, sha256,
                           width, height, created_by)
       VALUES ($1, $2, 'background', $3, 'image/png', 1, $4, $5, $6, 'tester')
       RETURNING id`,
      [tenant.tenant.id, graveyard.id, key, sha256Of(randomUUID()), width, height],
    );
    return rows[0].id;
  }

  /** An admin request with a session cookie. */
  async function admin(method, path, cookie, body) {
    const headers = { origin: app.base };
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${app.base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, body: json, text };
  }

  /** An agent request: bearer key only, no cookie, no origin. */
  async function agent(method, path, { key, authorization, body } = {}) {
    const headers = {};
    if (authorization !== undefined) headers.authorization = authorization;
    else if (key !== undefined) headers.authorization = `Bearer ${key}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${app.base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const buffer = Buffer.from(await res.arrayBuffer());
    let json = null;
    try {
      json = JSON.parse(buffer.toString('utf8'));
    } catch {
      json = null;
    }
    return { status: res.status, body: json, buffer, type: res.headers.get('content-type') };
  }

  const base = (tenantSlug = slug, graveyard = 'north') =>
    `/api/admin/t/${tenantSlug}/g/${graveyard}/ai-mapping`;
  const agentPath = (runId, tenantSlug = slug, graveyard = 'north') =>
    `/api/agent/t/${tenantSlug}/g/${graveyard}/runs/${runId}`;
  const area = (id, rect) => ({ source: { kind: 'asset', id }, rect });
  const WIDE = { x: 0, y: 0, width: 3000, height: 300 };
  /** The four corners of a box, as an outline. */
  const rectOutline = ([x0, y0, x1, y1]) => [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  const KNOWN = [
    { section: 'II', label: '1', outline: rectOutline([1100, 20, 1200, 40]) },
    { section: null, label: null, outline: rectOutline([2000, 100, 2010, 110]) },
    { section: null, label: null, outline: rectOutline([400, 100, 410, 110]) },
  ];

  /** Creates an agent run as the mapper. @returns {Promise<{ run, key, text, expires_at }>} */
  async function createAgentRun(body, { tenantSlug = slug, graveyard = 'north', cookie } = {}) {
    const res = await admin(
      'POST',
      `${base(tenantSlug, graveyard)}/agent-runs`,
      cookie ?? cookies.mapper,
      body,
    );
    assert.equal(res.status, 201, res.text);
    const key = res.body.agent.instructions.match(KEY_IN_TEXT)[0];
    return {
      run: res.body.run,
      key,
      text: res.body.agent.instructions,
      expires_at: res.body.agent.expires_at,
    };
  }

  /** The run as the admin sees it. */
  async function adminRun(id, graveyard = 'north') {
    const res = await admin('GET', `${base(slug, graveyard)}/runs/${id}`, cookies.mapper);
    assert.equal(res.status, 200, res.text);
    return res.body.run;
  }

  function assertUnauthorized(res) {
    assert.equal(res.status, 401, res.body ? JSON.stringify(res.body) : 'no body');
    assert.equal(res.body?.error, UNAUTHORIZED);
    assert.equal(res.body?.details, undefined);
  }

  /** Rows as the agent writes them, relative to the crop: a box given as its four corners. */
  const row = (box, extra = {}) => ({
    corners: rectOutline(box),
    graves: 8,
    label: 'II 1',
    number_low: 1,
    number_high: 8,
    first_grave: 'left',
    certainty: 'high',
    cut_off: false,
    ...extra,
  });

  describe('gates and creation', () => {
    it('refuses a viewer and a tenant with the switch off', async () => {
      const viewer = await admin(
        'POST',
        `${base()}/agent-runs`,
        cookies.viewer,
        area(assets.wide, WIDE),
      );
      assert.equal(viewer.status, 403);
      const off = `agent-off-${s}`;
      await makeTenant(app.pool, off, ['north']);
      const cookie = await cookieFor(app.config, app.pool, {
        sub: `off-${s}`,
        groupRights: { [off]: ['view', 'map'] },
      });
      const refused = await admin(
        'POST',
        `${base(off)}/agent-runs`,
        cookie,
        area(assets.wide, WIDE),
      );
      assert.equal(refused.status, 403);
    });

    it('rejects known rows with a name, an outline of two points, or more than 1000', async () => {
      const named = await admin('POST', `${base()}/agent-runs`, cookies.mapper, {
        ...area(assets.wide, WIDE),
        known_rows: [
          { section: null, label: null, outline: rectOutline([0, 0, 10, 10]), name: 'Someone' },
        ],
      });
      assert.equal(named.status, 400);
      const two = await admin('POST', `${base()}/agent-runs`, cookies.mapper, {
        ...area(assets.wide, WIDE),
        known_rows: [
          {
            section: null,
            label: null,
            outline: [
              [0, 0],
              [10, 0],
            ],
          },
        ],
      });
      assert.equal(two.status, 400);
      const many = Array.from({ length: 1001 }, () => ({
        section: null,
        label: null,
        outline: rectOutline([0, 0, 5, 5]),
      }));
      const tooMany = await admin('POST', `${base()}/agent-runs`, cookies.mapper, {
        ...area(assets.wide, WIDE),
        known_rows: many,
      });
      assert.equal(tooMany.status, 400);
    });

    it('creates the run with the text once, three crops, and no cost', async () => {
      const created = await createAgentRun({ ...area(assets.wide, WIDE), known_rows: KNOWN });
      runs.one = created;
      assert.equal(created.run.executor, 'agent');
      assert.equal(created.run.status, 'running');
      assert.equal(created.run.crops_total, 3);
      assert.equal(created.run.estimated_usd, 0);
      assert.equal(created.run.cost_usd, 0);
      assert.ok(created.text.includes(`/api/agent/t/${slug}/g/north/runs/${created.run.id}`));
      const hours = (new Date(created.expires_at).getTime() - Date.now()) / DAY_MS;
      assert.ok(hours > 0.99 && hours <= 1.001, `expiry ${hours} days`);
      assert.equal(created.text.match(new RegExp(created.key, 'g')).length, 1);
    });

    it('does not show the key in any admin response, and makes a second run wait', async () => {
      const info = await admin('GET', base(), cookies.mapper);
      assert.equal(info.body.agent, true);
      assert.equal(info.body.active_run_id, runs.one.run.id);
      assert.ok(!info.text.includes(runs.one.key));
      const serverRun = await admin(
        'POST',
        `${base()}/runs`,
        cookies.mapper,
        area(assets.wide, WIDE),
      );
      assert.equal(serverRun.status, 409);
      const agentRun = await admin(
        'POST',
        `${base()}/agent-runs`,
        cookies.mapper,
        area(assets.wide, WIDE),
      );
      assert.equal(agentRun.status, 409);
    });

    it('sends the instructions and a key without a server key, while the estimate is still 503', async () => {
      const noKey = await startApp();
      try {
        const nk = await makeTenant(noKey.pool, noKeySlug, ['north']);
        await owner.query('UPDATE tenants SET ai_mapping_enabled = true WHERE slug = $1', [
          noKeySlug,
        ]);
        const cookie = await cookieFor(noKey.config, noKey.pool, {
          sub: `nokey-${s}`,
          groupRights: { [noKeySlug]: ['view', 'map'] },
        });
        const assetNoKey = await (async () => {
          const buf = await greyPng(3000, 300, 0);
          const sha = createHash('sha256').update(buf).digest('hex');
          const key = `${nk.tenant.id}/${nk.graveyards[0].id}/${sha}`;
          await noKey.storage?.put?.(key, buf, 'image/png');
          await createStorage(noKey.config.storage).put(key, buf, 'image/png');
          const { rows } = await owner.query(
            `INSERT INTO assets (tenant_id, graveyard_id, kind, storage_key, mime, bytes, sha256,
                                 width, height, created_by)
             VALUES ($1, $2, 'background', $3, 'image/png', $4, $5, 3000, 300, 'tester')
             RETURNING id`,
            [nk.tenant.id, nk.graveyards[0].id, key, buf.length, sha],
          );
          return rows[0].id;
        })();
        const created = await fetch(`${noKey.base}${base(noKeySlug)}/agent-runs`, {
          method: 'POST',
          headers: { cookie, origin: noKey.base, 'content-type': 'application/json' },
          body: JSON.stringify(area(assetNoKey, WIDE)),
        });
        assert.equal(created.status, 201);
        const estimate = await fetch(`${noKey.base}${base(noKeySlug)}/estimate`, {
          method: 'POST',
          headers: { cookie, origin: noKey.base, 'content-type': 'application/json' },
          body: JSON.stringify(area(assetNoKey, WIDE)),
        });
        assert.equal(estimate.status, 503);
      } finally {
        await noKey.close();
      }
    });

    it('refuses an area of more than 200 crops with 422 too_many_crops', async () => {
      const sha = createHash('sha256').update(`huge-${s}`).digest('hex');
      const { rows } = await owner.query(
        `INSERT INTO assets (tenant_id, graveyard_id, kind, storage_key, mime, bytes, sha256,
                             width, height, created_by)
         VALUES ($1, $2, 'background', $3, 'image/png', 1, $4, 20000, 20000, 'tester')
         RETURNING id`,
        [tenant.tenant.id, tenant.graveyards[0].id, `huge-${s}`, sha],
      );
      const huge = rows[0].id;
      const res = await admin(
        'POST',
        `${base()}/agent-runs`,
        cookies.mapper,
        area(huge, { x: 0, y: 0, width: 20000, height: 20000 }),
      );
      assert.equal(res.status, 422);
      assert.equal(res.body.details.reason, 'too_many_crops');
    });
  });

  describe('the agent reads and answers', () => {
    it('shows the progress of the run to its key', async () => {
      const res = await agent('GET', agentPath(runs.one.run.id), { key: runs.one.key });
      assert.equal(res.status, 200);
      assert.equal(res.body.crops_total, 3);
      assert.equal(res.body.crops_done, 0);
      assert.equal(res.body.next, 0);
      assert.deepEqual(res.body.crops[0], { n: 0, width: 1400, height: 300, done: false });
    });

    it('sends a crop as a PNG, and no-store', async () => {
      const res = await fetch(`${app.base}${agentPath(runs.one.run.id)}/crops/0`, {
        headers: { authorization: `Bearer ${runs.one.key}` },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'image/png');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(Buffer.from(await res.arrayBuffer())[0], 0x89);
    });

    it('gives the known rows that meet each crop, in crop pixels', async () => {
      const c0 = await agent('GET', `${agentPath(runs.one.run.id)}/crops/0/known`, {
        key: runs.one.key,
      });
      assert.equal(c0.body.rows.length, 2);
      assert.deepEqual(c0.body.rows[0], {
        section: 'II',
        label: '1',
        outline: rectOutline([1100, 20, 1200, 40]),
      });
      assert.deepEqual(c0.body.rows[1].outline, rectOutline([400, 100, 410, 110]));
      const c1 = await agent('GET', `${agentPath(runs.one.run.id)}/crops/1/known`, {
        key: runs.one.key,
      });
      assert.equal(c1.body.rows.length, 2);
      assert.deepEqual(c1.body.rows[0].outline, rectOutline([50, 20, 150, 40]));
      assert.deepEqual(c1.body.rows[1].outline, rectOutline([950, 100, 960, 110]));
    });

    it('refuses a crop number that the run does not have, with 404', async () => {
      const res = await agent('GET', `${agentPath(runs.one.run.id)}/crops/3/known`, {
        key: runs.one.key,
      });
      assert.equal(res.status, 404);
    });

    it('refuses a badly shaped answer with 400 and the paths, and keeps the crop open', async () => {
      const res = await agent('PUT', `${agentPath(runs.one.run.id)}/crops/2`, {
        key: runs.one.key,
        body: { rows: [{ corners: 'x' }] },
      });
      assert.equal(res.status, 400);
      assert.ok(res.body.details.some((issue) => issue.path === 'rows.0.corners'));
      const progress = await agent('GET', agentPath(runs.one.run.id), { key: runs.one.key });
      assert.equal(progress.body.crops_done, 0);
    });

    it('stores an answer, replaces it when repeated, and merges rows of neighbouring crops', async () => {
      const a = row([1040, 20, 1200, 40]);
      const first = await agent('PUT', `${agentPath(runs.one.run.id)}/crops/0`, {
        key: runs.one.key,
        body: { rows: [a] },
      });
      assert.equal(first.status, 200);
      assert.deepEqual(
        {
          accepted: first.body.accepted,
          dropped: first.body.dropped,
          crops_done: first.body.crops_done,
          next: first.body.next,
          finished: first.body.finished,
        },
        { accepted: 1, dropped: [], crops_done: 1, next: 1, finished: false },
      );

      const repeated = await agent('PUT', `${agentPath(runs.one.run.id)}/crops/0`, {
        key: runs.one.key,
        body: { rows: [] },
      });
      assert.equal(repeated.body.crops_done, 1);
      assert.equal(repeated.body.accepted, 0);
      await agent('PUT', `${agentPath(runs.one.run.id)}/crops/0`, {
        key: runs.one.key,
        body: { rows: [a] },
      });

      // The same grave row, seen cut off by the crop starting at x = 1050.
      const b = row([0, 20, 150, 40], { cut_off: true });
      const second = await agent('PUT', `${agentPath(runs.one.run.id)}/crops/1`, {
        key: runs.one.key,
        body: { rows: [b] },
      });
      assert.equal(second.body.crops_done, 2);
      assert.equal(second.body.next, 2);
      const admin1 = await adminRun(runs.one.run.id);
      assert.equal(admin1.suggestions.length, 1, 'the two sightings are one row');
      assert.deepEqual(Math.min(...admin1.suggestions[0].corners.map(([x]) => x)), 1040);
      assert.equal(admin1.suggestions[0].rect, undefined);
      assert.equal(admin1.executor, 'agent');
    });

    it('cancels the run as an admin: the key stops, and the suggestions stay', async () => {
      const cancelled = await admin(
        'POST',
        `${base()}/runs/${runs.one.run.id}/cancel`,
        cookies.mapper,
      );
      assert.equal(cancelled.status, 200);
      assert.equal(cancelled.body.run.status, 'cancelled');
      const after = await adminRun(runs.one.run.id);
      assert.equal(after.suggestions.length, 1);
      assertUnauthorized(await agent('GET', agentPath(runs.one.run.id), { key: runs.one.key }));
    });

    it('answers two crops at the same time and loses neither', async () => {
      const created = await createAgentRun({ ...area(assets.wide, WIDE) });
      runs.two = created;
      const [x, y] = await Promise.all([
        agent('PUT', `${agentPath(created.run.id)}/crops/0`, {
          key: created.key,
          body: { rows: [row([1040, 20, 1200, 40])] },
        }),
        agent('PUT', `${agentPath(created.run.id)}/crops/1`, {
          key: created.key,
          body: { rows: [row([0, 20, 150, 40], { cut_off: true })] },
        }),
      ]);
      assert.equal(x.status, 200);
      assert.equal(y.status, 200);
      const progress = await agent('GET', agentPath(created.run.id), { key: created.key });
      assert.equal(progress.body.crops_done, 2);
      assert.equal((await adminRun(created.run.id)).suggestions.length, 1);
    });

    it('finishes the run with the last answer; the key stays until it expires', async () => {
      const last = await agent('PUT', `${agentPath(runs.two.run.id)}/crops/2`, {
        key: runs.two.key,
        body: { rows: [] },
      });
      assert.equal(last.status, 200);
      assert.equal(last.body.finished, true);
      assert.equal(last.body.next, null);
      assert.equal(last.body.crops_done, 3);
      const finished = await adminRun(runs.two.run.id);
      assert.equal(finished.status, 'done');
      assert.equal(finished.suggestions.length, 1);
      assert.equal(finished.error_code, null);
      const { rows } = await owner.query(
        'SELECT agent_key_hash IS NOT NULL AS held FROM ai_mapping_runs WHERE id = $1',
        [runs.two.run.id],
      );
      assert.equal(rows[0].held, true, 'the key is held while it is valid');
    });

    it('answers a finished run: GET says finished, every other call is 409', async () => {
      const id = runs.two.run.id;
      const progress = await agent('GET', agentPath(id), { key: runs.two.key });
      assert.equal(progress.status, 200);
      assert.equal(progress.body.finished, true);
      assert.equal(progress.body.crops_done, 3);
      const replay = await agent('PUT', `${agentPath(id)}/crops/2`, {
        key: runs.two.key,
        body: { rows: [] },
      });
      assert.equal(replay.status, 409);
      assert.equal(replay.body?.error, 'The run is finished');
      const crop = await agent('GET', `${agentPath(id)}/crops/0`, { key: runs.two.key });
      assert.equal(crop.status, 409);
      assert.equal(crop.body?.error, 'The run is finished');
      const known = await agent('GET', `${agentPath(id)}/crops/0/known`, { key: runs.two.key });
      assert.equal(known.status, 409);
      assert.equal(known.body?.error, 'The run is finished');
      assertUnauthorized(await agent('GET', agentPath(id), { key: newAgentKey() }));
    });

    it('answers a finished run with 401 once its key has expired, and clears the key', async () => {
      await owner.query(
        `UPDATE ai_mapping_runs SET agent_key_expires_at = now() - interval '1 minute' WHERE id = $1`,
        [runs.two.run.id],
      );
      assertUnauthorized(await agent('GET', agentPath(runs.two.run.id), { key: runs.two.key }));
      await adminRun(runs.two.run.id);
      await admin('GET', base(), cookies.mapper);
      const { rows } = await owner.query(
        'SELECT agent_key_hash, agent_key_expires_at, status FROM ai_mapping_runs WHERE id = $1',
        [runs.two.run.id],
      );
      assert.equal(rows[0].status, 'done');
      assert.equal(rows[0].agent_key_hash, null);
      assert.equal(rows[0].agent_key_expires_at, null);
    });

    it('answers a blank crop with 204 and no rows, and finishes a one-crop run', async () => {
      const created = await createAgentRun({
        ...area(assets.blank, { x: 0, y: 0, width: 300, height: 300 }),
      });
      runs.blank = created;
      const res = await agent('GET', `${agentPath(created.run.id)}/crops/0`, { key: created.key });
      assert.equal(res.status, 204);
      const finished = await adminRun(created.run.id);
      assert.equal(finished.status, 'done');
      assert.deepEqual(finished.suggestions, []);
      const progress = await agent('GET', agentPath(created.run.id), { key: created.key });
      assert.equal(progress.status, 200);
      assert.equal(progress.body.finished, true);
    });
  });

  describe('a map image missing from storage', () => {
    it('answers the crop with 409 background_missing, records nothing, and lets the run be cancelled', async () => {
      const missing = await addMissingBackground('north', 300, 300);
      const created = await createAgentRun(area(missing, { x: 0, y: 0, width: 300, height: 300 }));
      runs.missing = created;
      const res = await agent('GET', `${agentPath(created.run.id)}/crops/0`, { key: created.key });
      assert.equal(res.status, 409, res.text ?? '');
      assert.equal(res.body.details.code, 'background_missing');
      assert.equal(res.body.error.includes('missing'), true);
      assert.equal(JSON.stringify(res.body).includes('/'), false, 'no storage key in the reply');
      assert.equal(res.type, 'application/json; charset=utf-8');

      const progress = await agent('GET', agentPath(created.run.id), { key: created.key });
      assert.equal(progress.body.crops_done, 0, 'the crop is not recorded');
      assert.equal(progress.body.finished, false);
      assert.equal((await adminRun(created.run.id)).status, 'running');

      const again = await agent('GET', `${agentPath(created.run.id)}/crops/0`, {
        key: created.key,
      });
      assert.equal(again.status, 409, 'asking again gives the same answer');

      const cancelled = await admin(
        'POST',
        `${base()}/runs/${created.run.id}/cancel`,
        cookies.mapper,
      );
      assert.equal(cancelled.status, 200);
      assert.equal(cancelled.body.run.status, 'cancelled');
    });
  });

  describe('keys', () => {
    it('gives the same 401 for every wrong key, header, run, tenant and graveyard', async () => {
      const created = await createAgentRun({ ...area(assets.wide, WIDE) });
      runs.auth = created;
      const id = created.run.id;
      assertUnauthorized(await agent('GET', agentPath(id), { key: newAgentKey() }));
      assertUnauthorized(await agent('GET', agentPath(id)));
      assertUnauthorized(
        await agent('GET', agentPath(id), { authorization: `Basic ${created.key}` }),
      );
      assertUnauthorized(await agent('GET', agentPath(id), { key: 'sgm_short' }));
      assertUnauthorized(
        await agent('GET', agentPath('00000000-0000-4000-8000-000000000000'), { key: created.key }),
      );
      assertUnauthorized(await agent('GET', agentPath('not-a-uuid'), { key: created.key }));
      assertUnauthorized(await agent('GET', agentPath(id, 'no-such-tenant'), { key: created.key }));
      assertUnauthorized(await agent('GET', agentPath(id, slug, 'south'), { key: created.key }));
      assertUnauthorized(await agent('GET', agentPath(id, slugB, 'north'), { key: created.key }));
    });

    it('refuses the key of another tenant and another run', async () => {
      const otherKey = newAgentKey();
      const { rows } = await owner.query(
        `INSERT INTO ai_mapping_runs (tenant_id, graveyard_id, created_by, status, source_kind,
            source_id, rect, executor, model, effort, prompt_version, crop_px, crop_overlap_px,
            crops_total, crops, estimated_usd, reserved_usd, agent_key_hash, agent_key_expires_at)
         VALUES ($1, $2, 'tester', 'running', 'asset', $3, '{}'::jsonb, 'agent', 'agent', NULL,
            1, 1400, 350, 1, '[{"x":0,"y":0,"width":300,"height":300}]'::jsonb, 0, 0, $4,
            now() + interval '1 day')
         RETURNING id`,
        [tenantB.tenant.id, tenantB.graveyards[0].id, assets.wide, hashAgentKey(otherKey)],
      );
      assertUnauthorized(await agent('GET', agentPath(runs.auth.run.id), { key: otherKey }));
      assertUnauthorized(await agent('GET', agentPath(rows[0].id, slugB), { key: runs.auth.key }));
      const own = await agent('GET', agentPath(rows[0].id, slugB), { key: otherKey });
      assert.equal(own.status, 200);
    });

    it('stops at once when the switch is off, and works again when it is on', async () => {
      await owner.query('UPDATE tenants SET ai_mapping_enabled = false WHERE slug = $1', [slug]);
      assertUnauthorized(await agent('GET', agentPath(runs.auth.run.id), { key: runs.auth.key }));
      await owner.query('UPDATE tenants SET ai_mapping_enabled = true WHERE slug = $1', [slug]);
      assert.equal(
        (await agent('GET', agentPath(runs.auth.run.id), { key: runs.auth.key })).status,
        200,
      );
    });

    it('issues a new key that replaces the old one', async () => {
      const old = runs.auth.key;
      const rotated = await admin(
        'POST',
        `${base()}/runs/${runs.auth.run.id}/agent-key`,
        cookies.mapper,
      );
      assert.equal(rotated.status, 200);
      const fresh = rotated.body.agent.instructions.match(KEY_IN_TEXT)[0];
      assert.notEqual(fresh, old);
      assertUnauthorized(await agent('GET', agentPath(runs.auth.run.id), { key: old }));
      assert.equal((await agent('GET', agentPath(runs.auth.run.id), { key: fresh })).status, 200);
      runs.auth.key = fresh;
    });

    it('ends an expired key: the run is failed when nothing was answered, and the key is gone', async () => {
      await owner.query(
        `UPDATE ai_mapping_runs SET agent_key_expires_at = now() - interval '1 minute' WHERE id = $1`,
        [runs.auth.run.id],
      );
      assertUnauthorized(await agent('GET', agentPath(runs.auth.run.id), { key: runs.auth.key }));
      const run = await adminRun(runs.auth.run.id);
      assert.equal(run.status, 'failed');
      assert.equal(run.error_code, 'agent_expired');
      assert.equal(run.suggestions.length, 0);
    });

    it('stops a run whose key expired after one answer, and keeps its suggestions', async () => {
      const created = await createAgentRun({ ...area(assets.wide, WIDE) });
      runs.partial = created;
      await agent('PUT', `${agentPath(created.run.id)}/crops/0`, {
        key: created.key,
        body: { rows: [row([1040, 20, 1200, 40])] },
      });
      await owner.query(
        `UPDATE ai_mapping_runs SET agent_key_expires_at = now() - interval '1 minute' WHERE id = $1`,
        [created.run.id],
      );
      await admin('GET', base(), cookies.mapper);
      const run = await adminRun(created.run.id);
      assert.equal(run.status, 'stopped');
      assert.equal(run.error_code, 'agent_expired');
      assert.equal(run.suggestions.length, 1);
      assert.equal(run.estimated_usd, 0);
    });

    it('takes known rows of up to 1000 rows in a body over 100 kB', async () => {
      const rows = Array.from({ length: 1000 }, (_, i) => ({
        section: 'Ä'.repeat(20),
        label: 'Ä'.repeat(20),
        outline: rectOutline([100000 + i, 150000, 100100 + i, 150050]),
      }));
      const body = JSON.stringify({ ...area(assets.wide, WIDE), known_rows: rows });
      assert.ok(Buffer.byteLength(body) > 100 * 1024, 'the body is over the default limit');
      const res = await fetch(`${app.base}${base()}/agent-runs`, {
        method: 'POST',
        headers: { cookie: cookies.mapper, origin: app.base, 'content-type': 'application/json' },
        body,
      });
      assert.equal(res.status, 201);
      const json = await res.json();
      runs.big = { run: json.run, key: json.agent.instructions.match(KEY_IN_TEXT)[0] };
    });
  });

  describe('lists, audit and retention', () => {
    it('shows the finished runs with suggestions as recent runs', async () => {
      const stopped = await admin(
        'POST',
        `${base()}/runs/${runs.big.run.id}/cancel`,
        cookies.mapper,
      );
      assert.equal(stopped.status, 200);
      const info = await admin('GET', base(), cookies.mapper);
      const ids = info.body.recent_runs.map((item) => item.id);
      assert.ok(ids.includes(runs.two.run.id));
      assert.ok(ids.includes(runs.one.run.id));
      assert.ok(!ids.includes(runs.blank.run.id), 'a run without suggestions is not listed');
      const listed = info.body.recent_runs.find((item) => item.id === runs.two.run.id);
      assert.equal(listed.executor, 'agent');
      assert.equal(listed.suggestions, 1);
      assert.deepEqual(listed.source, { kind: 'asset', id: assets.wide });
    });

    it('writes the start of an agent run to the audit log, and never the key', async () => {
      const { rows } = await owner.query(
        `SELECT action, after::text AS after, target FROM audit_events
          WHERE tenant_id = $1 AND action LIKE 'ai.mapping.%'`,
        [tenant.tenant.id],
      );
      const starts = rows.filter(
        (r) => r.action === 'ai.mapping.start' && r.after.includes('"executor": "agent"'),
      );
      assert.ok(starts.length >= 2);
      for (const r of rows) assert.ok(!r.after.includes('sgm_'), 'no key in the audit');
    });

    it('clears the suggestions and the crop answers of old runs at the retention', async () => {
      const cleared = await clearOldAiSuggestions(app.pool, {
        now: new Date(Date.now() + 100 * DAY_MS),
      });
      assert.ok(cleared >= 2);
      const { rows } = await owner.query(
        'SELECT suggestions, crop_results, known_rows FROM ai_mapping_runs WHERE id = $1',
        [runs.two.run.id],
      );
      assert.deepEqual(rows[0].suggestions, []);
      assert.deepEqual(rows[0].crop_results, {});
      assert.deepEqual(rows[0].known_rows, []);
    });
  });

  describe('logs, the site gate and the rate limit', () => {
    /** Log lines written by the app under test, as text. */
    const logLines = [];
    /** @type {Awaited<ReturnType<typeof startApp>>} */
    let logApp;
    /** @type {Awaited<ReturnType<typeof startApp>>} */
    let gatedApp;
    /** @type {Awaited<ReturnType<typeof startApp>>} */
    let limitApp;

    before(async () => {
      const sink = new Writable({
        write(chunk, _encoding, done) {
          logLines.push(chunk.toString('utf8'));
          done();
        },
      });
      logApp = await startApp({
        env: { ANTHROPIC_API_KEY: FAKE_KEY },
        aiReader: { readRows: async () => ({ rows: [], usage: {} }) },
        logger: createLogger('info', sink),
      });
      // The log app has its own asset folder: give it the wide background, so its crops are read.
      const { rows: wide } = await owner.query('SELECT storage_key FROM assets WHERE id = $1', [
        assets.wide,
      ]);
      await createStorage(logApp.config.storage).put(
        wide[0].storage_key,
        await greyPng(3000, 300, 0),
        'image/png',
      );
      gatedApp = await startApp({ env: { GATE_PASSWORD: 'gate-test-password-123' } });
      limitApp = await startApp();
    });

    after(async () => {
      await logApp?.close();
      await gatedApp?.close();
      await limitApp?.close();
    });

    /** A request to one of the apps, with its own headers and JSON body. */
    async function rawAgent(target, method, path, { key, body } = {}) {
      const headers = {};
      if (key !== undefined) headers.authorization = `Bearer ${key}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(`${target.base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      return { status: res.status, headers: res.headers, body: json, text };
    }

    it('keeps the key out of the request log, for 200, 204, 400 and 401 replies', async () => {
      const created = await createAgentRun({ ...area(assets.wide, WIDE) });
      const id = created.run.id;
      const ok = await rawAgent(logApp, 'GET', agentPath(id), { key: created.key });
      assert.equal(ok.status, 200);
      assert.equal(ok.headers.get('cache-control'), 'no-store');
      const bad = await rawAgent(logApp, 'PUT', `${agentPath(id)}/crops/0`, {
        key: created.key,
        body: { rows: 'nope' },
      });
      assert.equal(bad.status, 400);
      assertUnauthorized(await rawAgent(logApp, 'GET', agentPath(id), { key: newAgentKey() }));
      const blank = await rawAgent(logApp, 'GET', `${agentPath(id)}/crops/1`, {
        key: created.key,
      });
      assert.ok([200, 204].includes(blank.status));
      assert.ok(logLines.length > 0, 'the requests were logged');
      assert.ok(!logLines.join('').includes(created.key), 'the key is not in the log');
      assert.ok(!logLines.join('').includes('sgm_'), 'no key-shaped text in the log');
    });

    it('serves a valid key through a site password gate, and gives JSON 401 without one', async () => {
      // The south graveyard: the north one has a run from the test above.
      const created = await createAgentRun(
        { ...area(assets.wideSouth, WIDE) },
        { graveyard: 'south' },
      );
      const id = created.run.id;
      const viaGate = await rawAgent(gatedApp, 'GET', agentPath(id, slug, 'south'), {
        key: created.key,
      });
      assert.equal(viaGate.status, 200, 'the gate does not stand in front of the agent');
      assert.equal(viaGate.body.crops_total, 3);
      const noKey = await rawAgent(gatedApp, 'GET', agentPath(id, slug, 'south'));
      assert.equal(noKey.status, 401);
      assert.equal(noKey.body?.error, UNAUTHORIZED);
      assert.ok(noKey.headers.get('content-type').includes('application/json'));
      const gatedPage = await rawAgent(gatedApp, 'GET', `/api/admin/t/${slug}/g/north/ai-mapping`);
      assert.notEqual(gatedPage.status, 200, 'other routes stay behind the gate');
    });

    it('allows 120 agent requests a minute per address, then answers 429', async () => {
      const path = agentPath(randomUUID());
      const statuses = [];
      let limited = null;
      for (let i = 0; i < 125 && !limited; i += 1) {
        const res = await rawAgent(limitApp, 'GET', path, { key: newAgentKey() });
        statuses.push(res.status);
        if (res.status === 429) limited = res;
      }
      assert.ok(limited, 'the 429 came');
      // The bucket refills one token every 500 ms, so a slow loop can let one more request through.
      assert.ok(statuses.length === 121 || statuses.length === 122, `got ${statuses.length}`);
      assert.ok(statuses.slice(0, 120).every((status) => status === 401));
      assert.ok(Number(limited.headers.get('retry-after')) >= 1);
      assert.equal(limited.headers.get('cache-control'), 'no-store');
    });
  });
});

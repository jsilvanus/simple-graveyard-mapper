import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';
import { createStorage } from '../../src/server/storage/index.js';
import { AiReaderError } from '../../src/server/ai/claude.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const FAKE_KEY = 'sk-ant-integration-fake-000000000000';
const ROW = {
  corners: [
    [20, 20],
    [200, 20],
    [200, 40],
    [20, 40],
  ],
  graves: 5,
  label: 'II 1',
  number_low: 1,
  number_high: 5,
  first_grave: 'left',
  certainty: 'high',
  cut_off: false,
};
const EXPECTED_ONE_CROP_USD = 0.1285;

/**
 * Fake reader. Its behaviour is read at each call from `state`, so a test can
 * change it while the app runs.
 */
function fakeReader() {
  const reader = {
    state: { rows: [ROW], usage: { input_tokens: 1000, output_tokens: 200 }, problem: null },
    calls: 0,
    async readRows() {
      reader.calls += 1;
      const { gate, error, rows, usage, problem } = reader.state;
      if (gate) await gate;
      if (error) throw error;
      return { rows: problem ? [] : rows, usage, problem };
    },
  };
  return reader;
}

/** A greyscale PNG of w x h, all black, so no crop is blank. */
async function blackPng(w, h) {
  return sharp(Buffer.alloc(w * h, 0), { raw: { width: w, height: h, channels: 1 } })
    .png()
    .toBuffer();
}

describe('AI mapping API', () => {
  const s = suffix();
  const slug = `ai-${s}`;
  const slugB = `ai-b-${s}`;
  let owner;
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {Awaited<ReturnType<typeof makeTenant>>} */
  let tenant;
  let reader;
  let storage;
  let north;
  let assetId;
  let otherTenantId;
  let otherGraveyardId;
  const cookies = {};

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    reader = fakeReader();
    app = await startApp({ env: { ANTHROPIC_API_KEY: FAKE_KEY }, aiReader: reader });
    storage = createStorage(app.config.storage);
    tenant = await makeTenant(app.pool, slug, ['north', 'south']);
    const tenantB = await makeTenant(app.pool, slugB, ['north']);
    otherTenantId = tenantB.tenant.id;
    otherGraveyardId = tenantB.graveyards[0].id;
    await owner.query('UPDATE tenants SET ai_mapping_enabled = true WHERE slug = ANY($1)', [
      [slug, slugB],
    ]);
    north = tenant.graveyards[0];
    cookies.mapper = await cookieFor(app.config, app.pool, {
      sub: `mapper-${s}`,
      groupRights: { [slug]: ['view', 'map'] },
    });
    cookies.admin = await cookieFor(app.config, app.pool, {
      sub: `admin-${s}`,
      groupRights: { [slug]: ['view', 'map', 'admin'] },
    });
    cookies.viewer = await cookieFor(app.config, app.pool, {
      sub: `viewer-${s}`,
      groupRights: { [slug]: ['view'] },
    });
    cookies.mapperB = await cookieFor(app.config, app.pool, {
      sub: `mapper-b-${s}`,
      groupRights: { [slugB]: ['view', 'map'] },
    });
    assetId = await addBackground(300, 300);
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  /** Stores a background image and its asset row. @returns {Promise<string>} asset id */
  async function addBackground(width, height) {
    const buffer = await blackPng(width, height);
    const sha = createHash('sha256').update(buffer).digest('hex');
    const key = `${tenant.tenant.id}/${north.id}/${sha}`;
    await storage.put(key, buffer, 'image/png');
    const { rows } = await owner.query(
      `INSERT INTO assets (tenant_id, graveyard_id, kind, storage_key, mime, bytes, sha256,
                           width, height, created_by)
       VALUES ($1, $2, 'background', $3, 'image/png', $4, $5, $6, $7, 'tester')
       RETURNING id`,
      [tenant.tenant.id, north.id, key, buffer.length, sha, width, height],
    );
    return rows[0].id;
  }

  /** An asset row for a background whose file is not in storage. @returns {Promise<string>} asset id */
  async function addMissingBackground(width, height) {
    const { rows } = await owner.query(
      `INSERT INTO assets (tenant_id, graveyard_id, kind, storage_key, mime, bytes, sha256,
                           width, height, created_by)
       VALUES ($1, $2, 'background', $3, 'image/png', 1, $4, $5, $6, 'tester')
       RETURNING id`,
      [
        tenant.tenant.id,
        north.id,
        `${tenant.tenant.id}/${north.id}/missing-${randomUUID()}`,
        createHash('sha256').update(randomUUID()).digest('hex'),
        width,
        height,
      ],
    );
    return rows[0].id;
  }

  function call(method, path, cookie, body) {
    const headers = { origin: app.base };
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    return fetch(`${app.base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(async (res) => {
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      return { status: res.status, body: json, text };
    });
  }

  const base = (tenantSlug = slug, graveyard = 'north') =>
    `/api/admin/t/${tenantSlug}/g/${graveyard}/ai-mapping`;
  const area = (id = assetId, rect = { x: 0, y: 0, width: 300, height: 300 }) => ({
    source: { kind: 'asset', id },
    rect,
  });

  /** Polls a run until it leaves "running". */
  async function waitForRun(runId, cookie = cookies.mapper) {
    for (let i = 0; i < 200; i += 1) {
      const res = await call('GET', `${base()}/runs/${runId}`, cookie);
      if (res.body.run.status !== 'running') return res.body.run;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail('run did not finish');
  }

  describe('gates', () => {
    it('is off by default: the tenant switch refuses with 403', async () => {
      const other = `ai-off-${s}`;
      await makeTenant(app.pool, other, ['north']);
      const cookie = await cookieFor(app.config, app.pool, {
        sub: `off-${s}`,
        groupRights: { [other]: ['view', 'map'] },
      });
      const status = await call('GET', base(other), cookie);
      assert.equal(status.status, 200);
      assert.equal(status.body.enabled, false);
      const refused = await call('POST', `${base(other)}/estimate`, cookie, area());
      assert.equal(refused.status, 403);
    });

    it('refuses a user without the map right with 403', async () => {
      const res = await call('POST', `${base()}/estimate`, cookies.viewer, area());
      assert.equal(res.status, 403);
    });

    it('refuses a user of another tenant on this graveyard', async () => {
      const res = await call('POST', `${base()}/estimate`, cookies.mapperB, area());
      assert.ok([403, 404].includes(res.status), `got ${res.status}`);
    });

    it('answers 503 without a key on the server', async () => {
      const noKey = await startApp();
      try {
        const other = `ai-nokey-${s}`;
        await makeTenant(noKey.pool, other, ['north']);
        await owner.query('UPDATE tenants SET ai_mapping_enabled = true WHERE slug = $1', [other]);
        const cookie = await cookieFor(noKey.config, noKey.pool, {
          sub: `nokey-${s}`,
          groupRights: { [other]: ['view', 'map'] },
        });
        const info = await fetch(`${noKey.base}${base(other)}`, { headers: { cookie } }).then((r) =>
          r.json(),
        );
        assert.equal(info.available, false);
        const res = await fetch(`${noKey.base}${base(other)}/estimate`, {
          method: 'POST',
          headers: { cookie, origin: noKey.base, 'content-type': 'application/json' },
          body: JSON.stringify(area()),
        });
        assert.equal(res.status, 503);
      } finally {
        await noKey.close();
      }
    });
  });

  describe('estimate and run', () => {
    it('estimates the cost of one crop and allows it', async () => {
      const res = await call('POST', `${base()}/estimate`, cookies.mapper, area());
      assert.equal(res.status, 200);
      assert.equal(res.body.crops, 1);
      assert.equal(res.body.estimated_usd, EXPECTED_ONE_CROP_USD);
      assert.equal(res.body.allowed, true);
      assert.equal(res.body.reason, null);
      assert.equal(res.body.max_run_usd, 2);
    });

    it('refuses a create when the confirmed estimate is too low', async () => {
      const res = await call('POST', `${base()}/runs`, cookies.mapper, {
        ...area(),
        confirmed_usd: 0.01,
      });
      assert.equal(res.status, 409);
    });

    it('runs to done, stores the suggestions and reports them', async () => {
      const res = await call('POST', `${base()}/runs`, cookies.mapper, {
        ...area(),
        confirmed_usd: EXPECTED_ONE_CROP_USD,
      });
      assert.equal(res.status, 201);
      const run = await waitForRun(res.body.run.id);
      assert.equal(run.status, 'done');
      assert.equal(run.crops_total, 1);
      assert.equal(run.crops_done, 1);
      assert.equal(run.error_code, null);
      assert.equal(run.suggestions.length, 1);
      assert.equal(run.suggestions[0].id, 'r1');
      assert.deepEqual(run.suggestions[0].corners, ROW.corners);
      assert.equal(run.suggestions[0].angle_deg, 0);
      assert.equal(run.suggestions[0].rect, undefined);
      assert.ok(run.cost_usd > 0);
      assert.equal(run.estimated_usd, EXPECTED_ONE_CROP_USD);
    });

    it('shows a run per crop: the crop plan, the rows of each crop, and the crop image', async () => {
      const started = await call('POST', `${base()}/runs`, cookies.mapper, {
        ...area(),
        confirmed_usd: EXPECTED_ONE_CROP_USD,
      });
      assert.equal(started.status, 201);
      const runId = started.body.run.id;
      await waitForRun(runId);

      const list = await call('GET', `${base()}/runs/${runId}/crops`, cookies.mapper);
      assert.equal(list.status, 200);
      assert.equal(list.body.status, 'done');
      assert.equal(list.body.crops.length, 1);
      const [crop] = list.body.crops;
      assert.equal(crop.n, 0);
      assert.equal(crop.state, 'rows');
      assert.equal(crop.rows.length, 1);
      assert.deepEqual(crop.rows[0].corners, ROW.corners);

      const image = await fetch(`${app.base}${base()}/runs/${runId}/crops/0/image`, {
        headers: { cookie: cookies.mapper },
      });
      assert.equal(image.status, 200);
      assert.match(image.headers.get('content-type') ?? '', /image\/png/);

      const missing = await call('GET', `${base()}/runs/${runId}/crops/9/image`, cookies.mapper);
      assert.equal(missing.status, 404);
    });

    it('keeps decisions with the run: accepted and rejected survive a reload, null clears one', async () => {
      const started = await call('POST', `${base()}/runs`, cookies.mapper, {
        ...area(),
        confirmed_usd: EXPECTED_ONE_CROP_USD,
      });
      assert.equal(started.status, 201);
      const runId = started.body.run.id;
      await waitForRun(runId);

      const none = await call('GET', `${base()}/runs/${runId}/decisions`, cookies.mapper);
      assert.equal(none.status, 200);
      assert.deepEqual(none.body.decisions, {});

      const put = await call('PUT', `${base()}/runs/${runId}/decisions`, cookies.mapper, {
        decisions: { r1: 'accepted', r2: 'rejected' },
      });
      assert.equal(put.status, 200);
      assert.deepEqual(put.body.decisions, { r1: 'accepted', r2: 'rejected' });

      const cleared = await call('PUT', `${base()}/runs/${runId}/decisions`, cookies.mapper, {
        decisions: { r2: null },
      });
      assert.equal(cleared.status, 200);
      assert.deepEqual(cleared.body.decisions, { r1: 'accepted' });

      const bad = await call('PUT', `${base()}/runs/${runId}/decisions`, cookies.mapper, {
        decisions: { r1: 'maybe' },
      });
      assert.equal(bad.status, 400);
      const unknownId = await call('PUT', `${base()}/runs/${runId}/decisions`, cookies.mapper, {
        decisions: { 'x\u0000': 'accepted' },
      });
      assert.equal(unknownId.status, 400);
    });

    it('keeps the working map byte-identical across a run', async () => {
      const mapPath = `${base().replace('/ai-mapping', '')}/map/working`;
      const before = await call('GET', mapPath, cookies.mapper);
      assert.equal(before.status, 200);
      const started = await call('POST', `${base()}/runs`, cookies.mapper, {
        ...area(),
        confirmed_usd: EXPECTED_ONE_CROP_USD,
      });
      assert.equal(started.status, 201);
      await waitForRun(started.body.run.id);
      const after = await call('GET', mapPath, cookies.mapper);
      assert.equal(after.text, before.text);
    });

    it('does not show a run of another tenant, and reports no active run', async () => {
      const { rows } = await owner.query(
        `INSERT INTO ai_mapping_runs (tenant_id, graveyard_id, created_by, status, source_kind,
            source_id, rect, model, effort, prompt_version, crop_px, crop_overlap_px, crops_total,
            estimated_usd, reserved_usd, finished_at)
         VALUES ($1, $2, 'tester', 'done', 'asset', $3, '{}'::jsonb, 'claude-opus-5-6', 'medium',
            1, 1400, 350, 1, 0.1285, 0.1285, now())
         RETURNING id`,
        [otherTenantId, otherGraveyardId, assetId],
      );
      const foreign = await call('GET', `${base()}/runs/${rows[0].id}`, cookies.mapper);
      assert.equal(foreign.status, 404);
      const own = await call('GET', `${base(slugB)}/runs/${rows[0].id}`, cookies.mapperB);
      assert.equal(own.status, 200);
      const info = await call('GET', base(), cookies.mapper);
      assert.equal(info.body.active_run_id, null);
    });
  });

  describe('concurrency and cancel', () => {
    it('refuses a second run while one is active, then cancels it and keeps no suggestions', async () => {
      let release;
      reader.state = { ...reader.state, gate: new Promise((resolve) => (release = resolve)) };
      const first = await call('POST', `${base()}/runs`, cookies.mapper, area());
      assert.equal(first.status, 201);
      const second = await call('POST', `${base()}/runs`, cookies.mapper, area());
      assert.equal(second.status, 409);
      const info = await call('GET', base(), cookies.mapper);
      assert.equal(info.body.active_run_id, first.body.run.id);

      const cancelled = await call(
        'POST',
        `${base()}/runs/${first.body.run.id}/cancel`,
        cookies.mapper,
      );
      assert.equal(cancelled.status, 200);
      assert.equal(cancelled.body.run.status, 'cancelled');
      const again = await call(
        'POST',
        `${base()}/runs/${first.body.run.id}/cancel`,
        cookies.mapper,
      );
      assert.equal(again.status, 409);

      reader.state = { ...reader.state, gate: null };
      release();
      await new Promise((resolve) => setTimeout(resolve, 100));
      const final = await call('GET', `${base()}/runs/${first.body.run.id}`, cookies.mapper);
      assert.equal(final.body.run.status, 'cancelled');
      assert.deepEqual(final.body.run.suggestions, []);
    });
  });

  it('cancel lets the requests in flight finish and counts their cost, and sends no more crops', async () => {
    const wide = await addBackground(3000, 300);
    let release;
    reader.state = {
      ...reader.state,
      gate: new Promise((resolve) => (release = resolve)),
      usage: { input_tokens: 1000, output_tokens: 200 },
    };
    const callsBefore = reader.calls;
    const created = await call(
      'POST',
      `${base()}/runs`,
      cookies.mapper,
      area(wide, { x: 0, y: 0, width: 3000, height: 300 }),
    );
    assert.equal(created.status, 201);
    const runId = created.body.run.id;
    assert.ok(created.body.run.crops_total > 2, 'the run has more crops than are in flight');

    // Both workers are waiting on the reader before the cancel.
    for (let i = 0; i < 200 && reader.calls < callsBefore + 2; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(reader.calls, callsBefore + 2);

    const cancelled = await call('POST', `${base()}/runs/${runId}/cancel`, cookies.mapper);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.run.status, 'cancelled');

    reader.state = { ...reader.state, gate: null };
    release();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const final = await call('GET', `${base()}/runs/${runId}`, cookies.mapper);
    assert.equal(final.body.run.status, 'cancelled');
    assert.ok(final.body.run.cost_usd > 0, 'the cost of the requests in flight is counted');
    assert.equal(final.body.run.crops_done, 0);
    assert.deepEqual(final.body.run.suggestions, []);
    assert.equal(reader.calls, callsBefore + 2, 'no crop is sent after the cancel');
  });

  describe('limits', () => {
    it('refuses a run whose estimate is over the run limit', async () => {
      const low = await startApp({ env: { AI_MAX_RUN_USD: '0.1' }, aiReader: reader });
      try {
        const cookie = await cookieFor(low.config, low.pool, {
          sub: `low-${s}`,
          groupRights: { [slug]: ['view', 'map'] },
        });
        const est = await fetch(`${low.base}${base()}/estimate`, {
          method: 'POST',
          headers: { cookie, origin: low.base, 'content-type': 'application/json' },
          body: JSON.stringify(area()),
        }).then((r) => r.json());
        assert.equal(est.allowed, false);
        assert.equal(est.reason, 'run_limit');
        const created = await fetch(`${low.base}${base()}/runs`, {
          method: 'POST',
          headers: { cookie, origin: low.base, 'content-type': 'application/json' },
          body: JSON.stringify(area()),
        });
        assert.equal(created.status, 422);
        const body = await created.json();
        assert.equal(body.details.reason, 'run_limit');
      } finally {
        await low.close();
      }
    });

    it('refuses a run that would pass the monthly limit', async () => {
      const monthly = await startApp({ env: { AI_MONTHLY_USD: '0.2' }, aiReader: reader });
      try {
        const cookie = await cookieFor(monthly.config, monthly.pool, {
          sub: `month-${s}`,
          groupRights: { [slug]: ['view', 'map'] },
        });
        const est = await fetch(`${monthly.base}${base()}/estimate`, {
          method: 'POST',
          headers: { cookie, origin: monthly.base, 'content-type': 'application/json' },
          body: JSON.stringify(area()),
        }).then((r) => r.json());
        assert.equal(est.reason, 'month_limit');
      } finally {
        await monthly.close();
      }
    });

    it('stops a run that could pass the run limit, and keeps what it has', async () => {
      const big = await addBackground(1500, 300);
      // The capped app reads the same asset directory, so the background is there.
      const capped = await startApp({
        env: { AI_MAX_RUN_USD: '0.4', STORAGE_LOCAL_DIR: app.config.storage.localDir },
        aiReader: reader,
      });
      try {
        const cookie = await cookieFor(capped.config, capped.pool, {
          sub: `cap-${s}`,
          groupRights: { [slug]: ['view', 'map'] },
        });
        reader.state = {
          ...reader.state,
          gate: null,
          usage: { input_tokens: 0, output_tokens: 10000 },
        };
        const created = await fetch(`${capped.base}${base()}/runs`, {
          method: 'POST',
          headers: { cookie, origin: capped.base, 'content-type': 'application/json' },
          body: JSON.stringify(area(big, { x: 0, y: 0, width: 1500, height: 300 })),
        });
        assert.equal(created.status, 201);
        const { run } = await created.json();
        let final = null;
        for (let i = 0; i < 200 && !final; i += 1) {
          const res = await fetch(`${capped.base}${base()}/runs/${run.id}`, {
            headers: { cookie },
          });
          const body = await res.json();
          if (body.run.status !== 'running') final = body.run;
          else await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert.equal(final.status, 'stopped');
        assert.equal(final.error_code, 'run_limit');
        assert.equal(final.crops_done, 1);
        reader.state = { ...reader.state, usage: { input_tokens: 1000, output_tokens: 200 } };
      } finally {
        await capped.close();
      }
    });
  });

  describe('failures and interruption', () => {
    it('fails the run when every crop fails, with the code', async () => {
      reader.state = { ...reader.state, error: new AiReaderError('unavailable') };
      const res = await call('POST', `${base()}/runs`, cookies.mapper, area());
      const run = await waitForRun(res.body.run.id);
      assert.equal(run.status, 'failed');
      assert.equal(run.error_code, 'unavailable');
      reader.state = { ...reader.state, error: null };
    });

    it('fails the run with background_missing when a map image file is gone, and sends nothing for it', async () => {
      const missing = await addMissingBackground(300, 300);
      const before = reader.calls;
      const res = await call('POST', `${base()}/runs`, cookies.mapper, area(missing));
      assert.equal(res.status, 201);
      const run = await waitForRun(res.body.run.id);
      assert.equal(run.status, 'failed');
      assert.equal(run.error_code, 'background_missing');
      assert.equal(run.cost_usd, 0);
      assert.equal(reader.calls, before, 'no request to the model for the crop');
    });

    it('stops at an authentication error', async () => {
      reader.state = { ...reader.state, error: new AiReaderError('auth', { status: 401 }) };
      const res = await call('POST', `${base()}/runs`, cookies.mapper, area());
      const run = await waitForRun(res.body.run.id);
      assert.equal(run.status, 'failed');
      assert.equal(run.error_code, 'auth');
      reader.state = { ...reader.state, error: null };
    });

    it('treats a refusal from the model as a skipped crop', async () => {
      reader.state = { ...reader.state, problem: 'refusal' };
      const res = await call('POST', `${base()}/runs`, cookies.mapper, area());
      const run = await waitForRun(res.body.run.id);
      assert.equal(run.status, 'failed');
      assert.equal(run.error_code, 'refusal');
      reader.state = { ...reader.state, problem: null };
    });

    it('ends a run left running by a stopped process, with its reserve as the cost', async () => {
      const otherSlug = `ai-int-${s}`;
      const other = await makeTenant(app.pool, otherSlug, ['north']);
      await owner.query('UPDATE tenants SET ai_mapping_enabled = true WHERE slug = $1', [
        otherSlug,
      ]);
      const { rows } = await owner.query(
        `INSERT INTO ai_mapping_runs (tenant_id, graveyard_id, created_by, status, source_kind,
            source_id, rect, model, effort, prompt_version, crop_px, crop_overlap_px, crops_total,
            estimated_usd, reserved_usd, updated_at)
         VALUES ($1, $2, 'tester', 'running', 'asset', $3, '{}'::jsonb, 'claude-opus-5-6', 'medium',
            1, 1400, 350, 1, 0.1285, 0.3285, now() - interval '20 minutes')
         RETURNING id`,
        [other.tenant.id, other.graveyards[0].id, assetId],
      );
      const cookie = await cookieFor(app.config, app.pool, {
        sub: `int-${s}`,
        groupRights: { [otherSlug]: ['view', 'map'] },
      });
      const res = await call('GET', `${base(otherSlug)}/runs/${rows[0].id}`, cookie);
      assert.equal(res.body.run.status, 'failed');
      assert.equal(res.body.run.error_code, 'interrupted');
      assert.equal(res.body.run.cost_usd, 0.3285);
    });
  });

  describe('records and secrets', () => {
    it('writes an audit event at start and at finish', async () => {
      const res = await call('POST', `${base()}/runs`, cookies.mapper, area());
      await waitForRun(res.body.run.id);
      const { rows } = await owner.query(
        `SELECT action FROM audit_events WHERE tenant_id = $1 AND action LIKE 'ai.mapping.%'`,
        [tenant.tenant.id],
      );
      const actions = rows.map((row) => row.action);
      assert.ok(actions.includes('ai.mapping.start'));
      assert.ok(actions.includes('ai.mapping.finish'));
    });

    it('never returns the key in any response', async () => {
      const responses = [
        await call('GET', base(), cookies.mapper),
        await call('POST', `${base()}/estimate`, cookies.mapper, area()),
        await call('GET', `/api/admin/t/${slug}/settings`, cookies.admin),
      ];
      for (const res of responses) assert.ok(!res.text.includes(FAKE_KEY));
    });

    it('adds the AI service information to the settings, not the flag to the public notice', async () => {
      const res = await call('GET', `/api/admin/t/${slug}/settings`, cookies.admin);
      assert.equal(res.body.ai_mapping.available, true);
      assert.equal(res.body.ai_mapping.provider, 'Anthropic');
      assert.equal(res.body.settings.ai_mapping_enabled, true);
    });
  });
});

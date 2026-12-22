import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

// Two six-point rows as they were saved before the repair existed: stored 1/4/1/4,
// with no data-ends. GET repairs them to 2/0 for the editor; the stored text keeps 1/4.
const RAW = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>
  <g data-layer="lines" data-visible-default="true" data-sort="2">
    <polygon id="l-A-1-single" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="1" data-end="4" data-entry-edge="1" data-headstone-edge="4" data-grave-count="10" points="10,3 10,6 0,6 0,3 0,0 10,0"/>
    <polygon id="l-A-2-single" data-kind="line" data-section="A" data-line="2" data-side="single" data-start="1" data-end="4" data-entry-edge="1" data-headstone-edge="4" data-grave-count="10" points="50,3 50,6 40,6 40,3 40,0 50,0"/>
  </g>
  <g data-layer="graves" data-visible-default="false" data-sort="3"><circle id="g-A-1-1" data-kind="grave" data-section="A" data-line="1" data-grave="1" cx="1" cy="1" r="1"/></g>
</svg>`;

/** The element tag with this id. Attributes are written in alphabetical order. */
function tagOf(svg, id) {
  return svg.match(new RegExp(`<polygon[^>]*id="${id}"[^>]*/>`))[0];
}

/** "start/end" of the row with this id. */
function endsOf(svg, id) {
  const tag = tagOf(svg, id);
  return `${tag.match(/data-start="(\d+)"/)[1]}/${tag.match(/data-end="(\d+)"/)[1]}`;
}

/** Moves row A's numbering to the given ends, as the number button does. */
function numberRowA(svg, start, end) {
  const tag = tagOf(svg, 'l-A-1-single');
  const moved = tag
    .replace(/data-start="\d+"/, `data-start="${start}"`)
    .replace(/data-end="\d+"/, `data-end="${end}"`);
  return svg.replace(tag, moved);
}

describe('saving edits to repaired rows', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const tenantSlug = `repair-save-${s}`;
  let tenantId;
  let graveyardId;
  const cookies = {};
  const path = `/api/admin/t/${tenantSlug}/g/north/map/working`;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    const made = await makeTenant(app.pool, tenantSlug, ['north']);
    tenantId = made.tenant.id;
    graveyardId = made.graveyards[0].id;
    const user = { sub: `mapper-repair-${s}`, groupRights: { [tenantSlug]: ['view', 'map'] } };
    cookies.mapper = await cookieFor(app.config, app.pool, user);
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  beforeEach(async () => {
    // Put the raw stored text back before each case, with lock version 1.
    await owner.query(
      `INSERT INTO map_working_copies (graveyard_id, tenant_id, svg, lock_version, updated_by)
       VALUES ($1, $2, $3, 1, 'seed')
       ON CONFLICT (graveyard_id) DO UPDATE SET svg = EXCLUDED.svg, lock_version = 1, updated_by = 'seed'`,
      [graveyardId, tenantId, RAW],
    );
  });

  function call(method, json) {
    const headers = { origin: app.base, cookie: cookies.mapper };
    if (json !== undefined) headers['content-type'] = 'application/json';
    return fetch(`${app.base}${path}`, {
      method,
      headers,
      body: json === undefined ? undefined : JSON.stringify(json),
      redirect: 'manual',
    });
  }

  async function loadRepaired() {
    const res = await call('GET');
    assert.equal(res.status, 200);
    return res.json();
  }

  function assertRowsAre(svg, first, second) {
    assert.equal(endsOf(svg, 'l-A-1-single'), first);
    assert.equal(endsOf(svg, 'l-A-2-single'), second);
  }

  it('saves a grave-count edit when the base is the repaired SVG the editor loaded', async () => {
    const body = await loadRepaired();
    assertRowsAre(body.svg, '2/0', '2/0');
    const edited = body.svg.replace('data-grave-count="10"', 'data-grave-count="9"');
    const res = await call('PUT', {
      svg: edited,
      lock_version: body.lock_version,
      base_svg: body.svg,
    });
    assert.equal(res.status, 200);
    const after = await loadRepaired();
    assertRowsAre(after.svg, '2/0', '2/0');
    assert.match(after.svg, /data-grave-count="9"/);
  });

  it('saves a grave-count edit when the base is the raw stored SVG (a tab opened before the repair)', async () => {
    const body = await loadRepaired();
    const edited = body.svg.replace('data-grave-count="10"', 'data-grave-count="9"');
    const res = await call('PUT', {
      svg: edited,
      lock_version: body.lock_version,
      base_svg: RAW,
    });
    assert.equal(res.status, 200);
    assertRowsAre((await loadRepaired()).svg, '2/0', '2/0');
  });

  it('saves a number-button edit on a repaired row, and both rows keep their ends', async () => {
    const body = await loadRepaired();
    // The number button on edge 5 (the other half of the opposite end) moves the numbering to 5/2.
    const edited = numberRowA(body.svg, 5, 2);
    const res = await call('PUT', {
      svg: edited,
      lock_version: body.lock_version,
      base_svg: body.svg,
    });
    assert.equal(res.status, 200);
    assertRowsAre((await loadRepaired()).svg, '5/2', '2/0');
  });
});

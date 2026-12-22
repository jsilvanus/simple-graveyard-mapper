import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

// Two rows in the lines layer. The save below changes row 1; row 9 is another editor's row.
const BASE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>
  <g data-layer="lines" data-visible-default="true" data-sort="2">
    <polygon id="l-A-1" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="0" data-end="2" data-grave-count="3" points="10,10 40,10 40,20 10,20"/>
    <polygon id="l-A-9" data-kind="line" data-section="A" data-line="9" data-side="single" data-start="0" data-end="2" data-grave-count="3" points="70,10 95,10 95,20 70,20"/>
  </g>
  <g data-layer="graves" data-visible-default="false" data-sort="3"/>
</svg>`;

/** Row 1 with its grave count changed, as one save writes it. */
function withCount(svg, count) {
  return svg.replace(/(id="l-A-1"[^>]*data-grave-count=")\d+"/, `$1${count}"`);
}

describe('saving the same change again', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const tenantSlug = `retry-save-${s}`;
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
    const user = { sub: `mapper-retry-${s}`, groupRights: { [tenantSlug]: ['view', 'map'] } };
    cookies.mapper = await cookieFor(app.config, app.pool, user);
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  beforeEach(async () => {
    await owner.query(
      `INSERT INTO map_working_copies (graveyard_id, tenant_id, svg, lock_version, updated_by)
       VALUES ($1, $2, $3, 1, 'seed')
       ON CONFLICT (graveyard_id) DO UPDATE SET svg = EXCLUDED.svg, lock_version = 1, updated_by = 'seed'`,
      [graveyardId, tenantId, BASE],
    );
  });

  function save(svg, baseSvg, lockVersion) {
    const headers = {
      origin: app.base,
      cookie: cookies.mapper,
      'content-type': 'application/json',
    };
    return fetch(`${app.base}${path}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ svg, base_svg: baseSvg, lock_version: lockVersion }),
      redirect: 'manual',
    });
  }

  it('the same save sent again after its answer was lost is accepted', async () => {
    const edited = withCount(BASE, 9);
    const first = await save(edited, BASE, 1);
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    // The client never saw the answer, so it sends the same save again with its old base.
    const again = await save(edited, BASE, 1);
    assert.equal(again.status, 200);
    const stored = await (
      await fetch(`${app.base}${path}`, {
        headers: { origin: app.base, cookie: cookies.mapper },
      })
    ).json();
    assert.match(stored.svg, /data-grave-count="9"/);
    assert.match(stored.svg, /id="l-A-9"/, 'the other row stays');
    assert.ok(firstBody.lock_version >= 1);
  });

  it('a different change to the same row is still a conflict', async () => {
    const first = await save(withCount(BASE, 9), BASE, 1);
    assert.equal(first.status, 200);
    const other = await save(withCount(BASE, 5), BASE, 1);
    assert.equal(other.status, 409);
  });
});

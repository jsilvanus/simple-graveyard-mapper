import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { withTenant } from '../../src/server/db/withTenant.js';
import { publishWorking, saveWorkingText } from '../../src/server/maps/service.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { makeTenant, startApp, suffix } from './auth-harness.js';

/**
 * Line 1 of section II is two pieces: the first numbers 1..6, the second starts
 * its numbering at place 7 (`data-place-from`) and has 4 graves.
 */
const piecesMap = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120" data-sigma-schema="1">
  <title>Two pieces of one line</title>
  <g data-layer="sections" data-name="Sections" data-visible-default="true" data-sort="0">
    <polygon id="s-II" data-kind="section" data-section="II" points="0,0 200,0 200,120 0,120"/>
  </g>
  <g data-layer="lines" data-name="Lines" data-visible-default="true" data-sort="1">
    <polygon id="l-II-1-single" data-kind="line" data-section="II" data-line="1" data-side="single" data-start="3" data-end="1" data-grave-count="6" points="0,0 60,0 60,10 0,10"/>
    <polygon id="l-II-1-second" data-kind="line" data-section="II" data-line="1" data-side="single" data-start="3" data-end="1" data-place-from="7" data-grave-count="4" points="100,0 140,0 140,10 100,10"/>
  </g>
  <g data-layer="graves" data-name="Graves" data-visible-default="false" data-sort="2"/>
</svg>`;

describe('locate across pieces of one line (place-from)', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const slug = `pcs-${suffix()}`;
  let tenantId;
  let northId;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp({});
    const made = await makeTenant(app.pool, slug, ['north']);
    tenantId = made.tenant.id;
    northId = made.graveyards[0].id;

    await withTenant(app.pool, tenantId, async (client) => {
      await saveWorkingText(client, {
        tenantId,
        graveyardId: northId,
        userSub: 'integration',
        svgText: piecesMap,
      });
      await publishWorking(client, {
        tenantId,
        graveyardId: northId,
        userSub: 'integration',
        note: 'pieces',
      });
    });

    for (const code of ['II.1.3', 'II.1.7', 'II.1.11']) {
      const [section, line, place] = code.split('.');
      await owner.query(
        `INSERT INTO graves (tenant_id, graveyard_id, grave_code, section, line, place, name, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'active')`,
        [tenantId, northId, code, section, Number(line), Number(place), `Haudattu ${code}`],
      );
    }
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  const pub = (path) => fetch(`${app.base}/api/public/${slug}/north${path}`);

  it('locates place 7 in the second piece, at its start, and returns only that piece', async () => {
    const res = await pub('/locate/II.1.7');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.row_ids, ['l-II-1-second']);
    assert.equal(body.point_kind, 'estimated');
    assert.ok(body.point.x >= 100 && body.point.x <= 140, `x ${body.point.x}`);
    assert.ok(body.point.y >= 0 && body.point.y <= 10, `y ${body.point.y}`);
    assert.ok(Math.abs(body.point.x - 100) < 1e-6);
  });

  it('locates place 3 in the first piece', async () => {
    const body = await (await pub('/locate/II.1.3')).json();
    assert.deepEqual(body.row_ids, ['l-II-1-single']);
    assert.ok(body.point.x > 0 && body.point.x < 60);
  });

  it('gives no point for place 11, which is past the last piece', async () => {
    const body = await (await pub('/locate/II.1.11')).json();
    assert.equal(body.point, null);
    assert.equal(body.point_kind, 'none');
  });
});

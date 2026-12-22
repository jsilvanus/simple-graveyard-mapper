import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';
import { parse, serialize } from '../../src/shared/svg/index.js';
import { createRowCommand } from '../../src/web/admin/core/lineOps.js';
import { createHistory } from '../../src/web/admin/core/commands.js';
import { diff } from '../../src/shared/svg/index.js';
import { walkElements } from '../../src/shared/svg/xml.js';
import {
  mergeOthersIntoDocument,
  moveOwnNewNumbers,
} from '../../src/web/admin/editor/collaborationSync.js';

// One section and one row. Both editors start from this map.
const BASE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>
  <g data-layer="lines" data-visible-default="true" data-sort="2">
    <polygon id="l-A-1" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="0" data-end="2" data-grave-count="3" points="10,10 40,10 40,20 10,20"/>
  </g>
  <g data-layer="graves" data-visible-default="false" data-sort="3"/>
</svg>`;

/** A new row number 5 in section A, drawn in a map as an editor does it. */
function drawRowFive(svg, top) {
  const doc = parse(svg);
  const history = createHistory();
  history.execute(
    createRowCommand(doc, {
      section: 'A',
      line: 5,
      points: [
        { x: 10, y: top },
        { x: 110, y: top },
        { x: 110, y: top + 10 },
        { x: 10, y: top + 10 },
      ],
    }),
    doc,
  );
  return serialize(doc);
}

describe('two editors who draw a row with the same number', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const tenantSlug = `same-ids-${s}`;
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
    const user = { sub: `mapper-same-ids-${s}`, groupRights: { [tenantSlug]: ['view', 'map'] } };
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
    return fetch(`${app.base}${path}`, {
      method: 'PUT',
      headers: { origin: app.base, cookie: cookies.mapper, 'content-type': 'application/json' },
      body: JSON.stringify({ svg, base_svg: baseSvg, lock_version: lockVersion }),
      redirect: 'manual',
    });
  }

  it('both rows are kept and the second save is not a conflict (U4, part 1)', async () => {
    const mineA = drawRowFive(BASE, 30);
    const mineB = drawRowFive(BASE, 60);
    const first = await save(mineA, BASE, 1);
    assert.equal(first.status, 200);
    const second = await save(mineB, BASE, 1);
    assert.equal(second.status, 200, 'no conflict when two editors draw row 5');
    const stored = await (
      await fetch(`${app.base}${path}`, { headers: { origin: app.base, cookie: cookies.mapper } })
    ).json();
    const rows = [...stored.svg.matchAll(/<polygon[^>]*data-kind="line"[^>]*>/g)].map((m) => m[0]);
    assert.equal(rows.length, 3, 'the base row and both new rows are stored');
    assert.equal(
      new Set(rows.map((r) => r.match(/id="([^"]+)"/)[1])).size,
      3,
      'each row has its own id',
    );
  });
  it('the later saver\u2019s row moves to 6 after the merge, and both rows are stored (U4, part 2)', async () => {
    const mineA = drawRowFive(BASE, 30);
    const mineB = drawRowFive(BASE, 60);
    const rowIdOf = (svg, base) => {
      const baseIds = new Set(
        [...walkElements(parse(base).documentElement)].map((el) => el.getAttribute('id')),
      );
      return [...walkElements(parse(svg).documentElement)]
        .map((el) => el.getAttribute('id'))
        .find((id) => id && !baseIds.has(id));
    };
    const aId = rowIdOf(mineA, BASE);
    const bId = rowIdOf(mineB, BASE);
    assert.equal((await save(mineA, BASE, 1)).status, 200);
    const second = await save(mineB, BASE, 1);
    assert.equal(second.status, 200);
    const body = await second.json();

    // B's editor merges A's row in, then moves its own row, as the editor does after a save.
    const doc = parse(mineB);
    mergeOthersIntoDocument(doc, { acknowledgedSvg: mineB, remoteSvg: body.svg });
    const otherNewIds = diff(parse(mineB), parse(body.svg)).added.map((c) => c.id);
    const moved = moveOwnNewNumbers(doc, { ownNewIds: [bId], otherNewIds });
    assert.deepEqual(moved.changed, [bId]);
    const third = await save(serialize(doc), body.svg, body.lock_version);
    assert.equal(third.status, 200);

    const stored = await (
      await fetch(`${app.base}${path}`, { headers: { origin: app.base, cookie: cookies.mapper } })
    ).json();
    const storedDoc = parse(stored.svg);
    const lineOf = (id) =>
      [...walkElements(storedDoc.documentElement)]
        .find((el) => el.getAttribute('id') === id)
        ?.getAttribute('data-line');
    assert.equal(lineOf(aId), '5', 'the first saver keeps 5');
    assert.equal(lineOf(bId), '6', 'the later saver has 6');
  });

  it('a map with old ids saves and loads with its ids unchanged (U12)', async () => {
    const old = BASE.replace(
      '</g>\n  <g data-layer="graves"',
      '<polygon id="l-A-7-single" data-kind="line" data-section="A" data-line="7" data-side="single" data-start="0" data-end="2" data-grave-count="3" points="10,50 110,50 110,60 10,60"/></g>\n  <g data-layer="graves"',
    );
    await owner.query(
      'UPDATE map_working_copies SET svg = $2, lock_version = 2 WHERE graveyard_id = $1',
      [graveyardId, old],
    );
    const before = await (
      await fetch(`${app.base}${path}`, { headers: { origin: app.base, cookie: cookies.mapper } })
    ).json();
    const edited = before.svg.replace(
      /(<polygon[^>]*?)data-grave-count="3"([^>]*id="l-A-7-single")/,
      '$1data-grave-count="4"$2',
    );
    assert.equal((await save(edited, before.svg, before.lock_version)).status, 200);
    const after = await (
      await fetch(`${app.base}${path}`, { headers: { origin: app.base, cookie: cookies.mapper } })
    ).json();
    assert.match(after.svg, /id="l-A-1"/);
    assert.match(after.svg, /id="l-A-7-single"/);
    assert.match(after.svg, /data-grave-count="4"/);
  });
});

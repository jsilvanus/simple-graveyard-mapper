import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

/** A map shaped like the real one: sections, 500 six-point rows, graves, roads, pathways, background. */
function bigMap() {
  const sections = `<polygon id="s-A" data-kind="section" data-section="A" points="0,0 4000,0 4000,4000 0,4000"/>`;
  const rows = [];
  const graves = [];
  for (let i = 0; i < 500; i++) {
    const x = (i % 25) * 150 + 10;
    const y = Math.floor(i / 25) * 150 + 10;
    // Six-point row: a hexagon-ish outline; start and end edges on the short sides.
    const pts = [
      [x, y],
      [x + 100, y],
      [x + 120, y + 40],
      [x + 100, y + 80],
      [x, y + 80],
      [x - 10, y + 40],
    ]
      .map(([a, b]) => `${a},${b}`)
      .join(' ');
    const line = i + 1;
    rows.push(
      `<polygon id="l-A-${line}-single" data-kind="line" data-section="A" data-line="${line}" data-side="single" data-start="0" data-end="3" data-grave-count="4" points="${pts}"/>`,
    );
    graves.push(
      `<circle id="g-A-${line}-1" data-kind="grave" data-section="A" data-line="${line}" data-grave="1" cx="${x + 20}" cy="${y + 40}" r="2"/>`,
    );
  }
  const roads = [
    `<path id="r-1" data-kind="road" data-id="1" data-name="Tie" d="M10 4000 L 3990 4000" data-road-width-left="2" data-road-width-right="2"/>`,
    `<path id="r-2" data-kind="road" data-id="2" d="M 10 10 C 500 10 900 500 3990 3990" data-road-width-left="2" data-road-width-right="2"/>`,
  ].join('\n');
  const pathways = `<path id="p-1" data-kind="pathway" data-id="1" d="M 100 100 L 300 300 L 500 300" data-road-width-left="1" data-road-width-right="1"/>`;
  const bg = `<g id="bg" data-tileset="TILESET" data-name="Background" data-dx="0" data-dy="0" data-scale="1" data-opacity="0.6" data-visible-default="true"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4000 4000" data-sigma-schema="1">
  <g data-layer="background" data-visible-default="true" data-sort="0">${bg}</g>
  <g data-layer="sections" data-visible-default="true" data-sort="1">${sections}</g>
  <g data-layer="lines" data-visible-default="true" data-sort="2">${rows.join('\n')}</g>
  <g data-layer="graves" data-visible-default="false" data-sort="3">${graves.join('\n')}</g>
  <g data-layer="roads" data-visible-default="true" data-sort="4">${roads}</g>
  <g data-layer="pathways" data-visible-default="true" data-sort="5">${pathways}</g>
</svg>`;
}

describe("publishing a map of Juha's size", () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const tenant = `large-${s}`;
  let cookie;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    await makeTenant(app.pool, tenant, ['north']);
    cookie = await cookieFor(app.config, app.pool, {
      sub: `mapper-large-${s}`,
      groupRights: { [tenant]: ['view', 'map'] },
    });
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  const mapPath = `/api/admin/t/${tenant}/g/north/map`;
  const call = (method, path, json) =>
    fetch(`${app.base}${path}`, {
      method,
      headers: {
        cookie,
        origin: app.base,
        ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: json !== undefined ? JSON.stringify(json) : undefined,
      redirect: 'manual',
    });

  it('saves and publishes the large map, with a preview step that cannot run in production', async () => {
    const svg = bigMap();
    const save = await call('PUT', `${mapPath}/working`, { svg, lock_version: 0 });
    assert.equal(save.status, 200, await save.clone().text());
    const saved = await save.json();
    assert.equal(
      saved.validation.errors.length,
      0,
      JSON.stringify(saved.validation.errors.slice(0, 3)),
    );

    const published = await call('POST', `${mapPath}/publish`, {});
    const text = await published.clone().text();
    assert.ok(published.status === 200 || published.status === 201, text);
    const body = await published.json();
    assert.equal(body.version.version_no, 1);

    const { rows } = await owner.query(
      `SELECT count(*)::int AS n FROM idx_lines il
         JOIN graveyards g ON g.id = il.graveyard_id JOIN tenants t ON t.id = g.tenant_id
        WHERE t.slug = $1`,
      [tenant],
    );
    assert.equal(rows[0].n, 500, 'index has all 500 rows');
  });
});

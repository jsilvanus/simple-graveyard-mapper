import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { writeZip } from '../../src/server/storage/zip.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

/** A schema 1 map with one section, one line and the given graves. */
function mapSvg(graves) {
  const circles = graves
    .map(
      (g) =>
        `<circle id="${g.id}" data-kind="grave" data-section="A" data-line="1" data-grave="${g.n}" cx="${g.cx}" cy="1" r="1"/>`,
    )
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="background" data-visible-default="true" data-sort="0"/>
  <g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>
  <g data-layer="lines" data-visible-default="true" data-sort="2"><polygon id="l-A-1" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="0" data-end="2" data-grave-count="${graves.length}" points="0,0 40,0 40,10 0,10"/></g>
  <g data-layer="graves" data-visible-default="false" data-sort="3">${circles}</g>
</svg>`;
}

/** Builds a .sigma archive (zip) holding the given map. */
function sigmaFile(graves) {
  return writeZip([
    { name: 'manifest.json', data: JSON.stringify({ format: 'sigma', schema: 1 }) },
    { name: 'map.svg', data: mapSvg(graves) },
  ]);
}

/** Grave ids in the working draft, e.g. ['g-A-1-1', 'g-A-1-2']. */
function graveIds(svgText) {
  return [...new Set(svgText.match(/g-A-1-\d+/g) ?? [])].sort();
}

/**
 * Import modes against a map that already has shapes. Fresh replaces the
 * draft with the file, so shapes missing from the file disappear. Conflict-aware
 * with no edit history on either side merges like additive, and keeps the
 * local version of shapes that differ.
 */
describe('map import modes on a map with shapes', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const tenantSlug = `imp-${s}`;
  const graveyardPath = `/api/admin/t/${tenantSlug}/g/north`;
  /** @type {string} */
  let mapperCookie;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    await makeTenant(app.pool, tenantSlug, ['north']);
    mapperCookie = await cookieFor(app.config, app.pool, {
      sub: `imp-mapper-${s}`,
      groupRights: { [tenantSlug]: ['view', 'map'] },
    });
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  function headers(extra = {}) {
    return { origin: app.base, cookie: mapperCookie, ...extra };
  }

  async function workingDraft() {
    const res = await fetch(`${app.base}${graveyardPath}/map/working`, {
      headers: headers(),
      redirect: 'manual',
    });
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  }

  async function saveWorking(graves) {
    const { lock_version: lockVersion } = await workingDraft();
    const res = await fetch(`${app.base}${graveyardPath}/map/working`, {
      method: 'PUT',
      headers: headers({ 'content-type': 'application/json' }),
      body: JSON.stringify({ svg: mapSvg(graves), lock_version: lockVersion }),
      redirect: 'manual',
    });
    assert.equal(res.status, 200, await res.clone().text());
  }

  async function importFile(buffer, mode) {
    const form = new FormData();
    form.append('sigma_file', new Blob([buffer]), 'test.sigma');
    form.append('merge_mode', mode);
    form.append('background_strategy', 'merge');
    return fetch(`${app.base}${graveyardPath}/import`, {
      method: 'POST',
      headers: headers(),
      body: form,
      redirect: 'manual',
    });
  }

  async function workingText() {
    return (await workingDraft()).svg;
  }

  it('fresh import from a file with fewer graves removes the other graves from the draft', async () => {
    await saveWorking([
      { id: 'g-A-1-1', n: 1, cx: 1 },
      { id: 'g-A-1-2', n: 2, cx: 5 },
      { id: 'g-A-1-3', n: 3, cx: 9 },
    ]);
    assert.deepEqual(graveIds(await workingText()), ['g-A-1-1', 'g-A-1-2', 'g-A-1-3']);

    const res = await importFile(sigmaFile([{ id: 'g-A-1-1', n: 1, cx: 1 }]), 'fresh');
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.merge_mode, 'fresh');

    assert.deepEqual(graveIds(await workingText()), ['g-A-1-1']);
  });

  it('fresh import of a map with only sections keeps a background layer to add to', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">' +
      '<g data-layer="sections" data-sort="0"><polygon id="s-1" data-kind="section" data-section="1" points="0,0 9,0 9,9"/></g></svg>';
    const file = writeZip([
      { name: 'manifest.json', data: '{}' },
      { name: 'map.svg', data: svg },
    ]);
    assert.equal((await importFile(file, 'fresh')).status, 200);
    const saved = await workingText();
    assert.match(saved, /data-layer="background"[\s\S]*data-layer="sections"/);
    assert.match(saved, /data-layer="graves"/);
  });

  it('conflict-aware with differing graves and no edit history merges as additive and keeps local graves', async () => {
    await saveWorking([
      { id: 'g-A-1-1', n: 1, cx: 1 },
      { id: 'g-A-1-2', n: 2, cx: 5 },
    ]);

    // The file moves g-A-1-1 (differs from the draft) and adds g-A-1-4.
    const res = await importFile(
      sigmaFile([
        { id: 'g-A-1-1', n: 1, cx: 90 },
        { id: 'g-A-1-2', n: 2, cx: 5 },
        { id: 'g-A-1-4', n: 4, cx: 20 },
      ]),
      'conflict-aware',
    );
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.status, 'completed');
    assert.equal(body.merge_mode, 'additive');

    const text = await workingText();
    assert.deepEqual(graveIds(text), ['g-A-1-1', 'g-A-1-2', 'g-A-1-4']);
    assert.match(
      text,
      /<circle cx="1"[^>]*id="g-A-1-1"/,
      'the local grave g-A-1-1 keeps its position',
    );
  });
});

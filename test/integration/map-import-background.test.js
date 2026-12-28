import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import unzipper from 'unzipper';
import { writeZip } from '../../src/server/storage/zip.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const TILES = readFileSync(new URL('../fixtures/sigma/tileset-small.sigma', import.meta.url));

const SECTION = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
  <g data-layer="sections" data-name="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="10,10 200,10 200,120 10,120"/></g>
</svg>`;

/** The tile fixture, with a drawing added to the same archive. */
async function fullSigma() {
  const { files } = await unzipper.Open.buffer(TILES);
  const entries = await Promise.all(
    files
      .filter((f) => f.type === 'File')
      .map(async (f) => ({ name: f.path, data: await f.buffer() })),
  );
  return writeZip([...entries, { name: 'map.svg', data: SECTION }]);
}

const tilesets = (svg) => [...svg.matchAll(/data-tileset="([^"]+)"/g)].map((m) => m[1]);
const hasSection = (svg) => svg.includes('data-section="A"');

describe('import with separate choices for drawing and background', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  let owner;
  let cookie;
  let full;
  const s = suffix();
  const tenantSlug = `impbg-${s}`;
  const names = ['both', 'tiles', 'drawing', 'kept', 'bad'];
  const mapPath = (g) => `/api/admin/t/${tenantSlug}/g/${g}`;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    await makeTenant(app.pool, tenantSlug, names);
    cookie = await cookieFor(app.config, app.pool, {
      sub: `impbg-${s}`,
      groupRights: { [tenantSlug]: ['view', 'map'] },
    });
    full = await fullSigma();
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  function send(graveyard, file, mergeMode, backgroundStrategy) {
    const form = new FormData();
    form.set('sigma_file', new Blob([file]), 'kartta.sigma');
    form.set('merge_mode', mergeMode);
    form.set('background_strategy', backgroundStrategy);
    return fetch(`${app.base}${mapPath(graveyard)}/import`, {
      method: 'POST',
      headers: { origin: app.base, cookie },
      body: form,
    });
  }

  async function ok(...args) {
    const res = await send(...args);
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  }

  async function working(graveyard) {
    const res = await fetch(`${app.base}${mapPath(graveyard)}/map/working`, {
      headers: { origin: app.base, cookie },
    });
    assert.equal(res.status, 200);
    return (await res.json()).svg;
  }

  it('one file brings both, and a second import adds nothing twice', async () => {
    assert.equal((await ok('both', full, 'additive', 'merge')).background, 'added');
    let svg = await working('both');
    assert.ok(hasSection(svg));
    assert.equal(tilesets(svg).length, 1);

    assert.equal((await ok('both', full, 'additive', 'merge')).background, 'kept');
    assert.equal((await ok('both', full, 'skip', 'replace')).background, 'replaced');
    svg = await working('both');
    assert.ok(hasSection(svg), 'the drawing stays');
    assert.equal(tilesets(svg).length, 1);
  });

  it('a tile package without a drawing brings the background only', async () => {
    const body = await ok('tiles', TILES, 'skip', 'merge');
    assert.equal(body.background, 'added');
    assert.equal(body.imported_elements, 0);
    assert.equal(tilesets(await working('tiles')).length, 1);
  });

  it('the drawing alone leaves the background out', async () => {
    assert.equal((await ok('drawing', full, 'additive', 'skip')).background, 'none');
    const svg = await working('drawing');
    assert.ok(hasSection(svg));
    assert.deepEqual(tilesets(svg), []);
  });

  it('a fresh drawing keeps the background that is there', async () => {
    await ok('kept', TILES, 'skip', 'merge');
    const before = tilesets(await working('kept'));
    await ok('kept', full, 'fresh', 'skip');
    const svg = await working('kept');
    assert.ok(hasSection(svg));
    assert.deepEqual(tilesets(svg), before);
  });

  it('refuses when nothing chosen is in the file', async () => {
    assert.equal((await send('bad', full, 'skip', 'skip')).status, 400);
    const drawingOnly = writeZip([
      { name: 'manifest.json', data: '{}' },
      { name: 'map.svg', data: SECTION },
    ]);
    assert.equal((await send('bad', drawingOnly, 'skip', 'merge')).status, 400);
  });
});

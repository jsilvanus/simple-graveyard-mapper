import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  planPreview,
  renderPreview,
  withPreviewStyle,
} from '../../../src/server/previews/renderer.js';
import { schedulePreview } from '../../../src/server/previews/job.js';

const MAP = (inner = '', bg = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">` +
  `<g data-layer="background" data-sort="0" data-visible-default="true">${bg}</g>` +
  `<g data-layer="sections" data-sort="1" data-visible-default="true">${inner}</g>` +
  `</svg>`;

/** A solid black 100x100 tile as PNG. */
async function blackTile(size = 100) {
  return sharp({ create: { width: size, height: size, channels: 3, background: '#000' } })
    .png()
    .toBuffer();
}

test('planPreview removes the background layer and lists tileset placements', () => {
  const plan = planPreview(
    MAP(
      '<polygon data-kind="section" id="s-A" points="0,0 10,0 10,10"/>',
      '<g data-dx="10" data-dy="20" data-scale="2" data-tileset="6f0b0d4e-1111-4222-8333-444455556666" id="bg"/>',
    ),
  );
  assert.deepEqual(plan.viewBox, [0, 0, 1000, 1000]);
  assert.equal(plan.placements.length, 1);
  assert.equal(plan.placements[0].dx, 10);
  assert.equal(plan.placements[0].scale, 2);
  assert.ok(!plan.vectorSvg.includes('data-layer="background"'));
  assert.ok(plan.vectorSvg.includes('id="s-A"'));
});

test('planPreview refuses a map without a usable viewBox', () => {
  assert.throws(
    () => planPreview('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 0"></svg>'),
    /viewBox/,
  );
});

test('renderPreview returns a 1600 by 1200 grayscale PNG', async () => {
  const out = await renderPreview({
    svgContent: MAP(
      '<polygon data-kind="section" id="s-A" points="100,100 900,100 900,900 100,900" fill="none" stroke="#000" stroke-width="20"/>',
    ),
    backgrounds: [],
    readTile: async () => null,
  });
  const meta = await sharp(out.pngBuffer).metadata();
  assert.equal(meta.width, 1600);
  assert.equal(meta.height, 1200);
  const { data, info } = await sharp(out.pngBuffer).raw().toBuffer({ resolveWithObject: true });
  const i = (50 * info.width + 50) * info.channels;
  assert.equal(data[i], data[i + 1], 'grayscale: red equals green');
  assert.equal(data[i + 1], data[i + 2], 'grayscale: green equals blue');
  assert.equal(out.missingTiles, 0);
});

test('a background tile is drawn where its placement says', async () => {
  const tile = await blackTile(100);
  const out = await renderPreview({
    svgContent: MAP(),
    backgrounds: [
      { dx: 400, dy: 400, scale: 2, tiles: [{ x: 0, y: 0, width: 100, height: 100, asset: 'a1' }] },
    ],
    readTile: async (id) => (id === 'a1' ? tile : null),
  });
  const { data, info } = await sharp(out.pngBuffer).raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => data[(y * info.width + x) * info.channels];
  // The map is 1000 units wide, fitted into 1600x1200: scale 1.2 and an 80 px left offset.
  // The tile covers map units 400..600, so pixels around x 560..800 are dark.
  // Background pictures are drawn at 30 % opacity, so a black tile reads as mid-light grey.
  assert.ok(at(700, 600) < 210, 'inside the placed tile is darker than white');
  assert.ok(at(100, 100) > 240, 'outside the tile stays white');
  assert.equal(out.missingTiles, 0);
});

test('a missing tile is counted and skipped, not fatal', async () => {
  const out = await renderPreview({
    svgContent: MAP(),
    backgrounds: [
      { dx: 0, dy: 0, scale: 1, tiles: [{ x: 0, y: 0, width: 100, height: 100, asset: 'gone' }] },
    ],
    readTile: async () => null,
  });
  assert.equal(out.missingTiles, 1);
  assert.ok(out.pngBuffer.length > 0);
});

test('schedulePreview runs jobs one after another and never rejects', async () => {
  const order = [];
  const warnings = [];
  const log = { warn: (obj, msg) => warnings.push([obj.label, msg]) };
  const first = schedulePreview(
    async () => {
      await new Promise((r) => setTimeout(r, 20));
      order.push('first');
    },
    log,
    'a',
  );
  const second = schedulePreview(
    async () => {
      throw new Error('render broke');
    },
    log,
    'b',
  );
  const third = schedulePreview(
    async () => {
      order.push('third');
    },
    log,
    'c',
  );
  await Promise.all([first, second, third]);
  assert.deepEqual(order, ['first', 'third']);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0][0], 'b');
});

test('planPreview also lists single-picture backgrounds (data-asset)', () => {
  const plan = planPreview(
    MAP(
      '',
      '<g data-asset="11111111-2222-4333-8444-555555555555" data-dx="5" data-dy="6" data-scale="1" id="bg"/>',
    ),
  );
  assert.equal(plan.placements.length, 1);
  assert.equal(plan.placements[0].asset, '11111111-2222-4333-8444-555555555555');
  assert.equal(plan.placements[0].tileset, null);
});

test('withPreviewStyle adds a plain line style to the root', () => {
  const styled = withPreviewStyle(MAP());
  assert.ok(styled.includes('<style>'));
  assert.ok(styled.indexOf('<style>') > styled.indexOf('<svg'));
});

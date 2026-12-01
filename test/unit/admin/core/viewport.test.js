import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  clampZoom,
  createViewport,
  fitBox,
  panBy,
  pxToVector,
  toScreen,
  toVector,
  zoomAt,
} from '../../../../src/web/admin/core/viewport.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('zoom range is 10% to 4000%', () => {
  assert.equal(MIN_ZOOM, 0.1);
  assert.equal(MAX_ZOOM, 40);
  assert.equal(clampZoom(0.001), 0.1);
  assert.equal(clampZoom(1000), 40);
  assert.equal(clampZoom(NaN), 1);
});

test('screen and vector coordinates round trip at 4000%', () => {
  let vp = createViewport({ width: 800, height: 600 });
  vp = zoomAt(vp, 400, 300, 40);
  assert.equal(vp.zoom, 40);
  const v = toVector(vp, 123.4, 567.8);
  const s = toScreen(vp, v.x, v.y);
  close(s.x, 123.4, 1e-6);
  close(s.y, 567.8, 1e-6);
});

test('zoom at a point keeps that point fixed on screen', () => {
  const vp = createViewport({ width: 800, height: 600, zoom: 2, panX: 10, panY: -20 });
  const before = toVector(vp, 250, 130);
  const zoomed = zoomAt(vp, 250, 130, 3.5);
  const after = toVector(zoomed, 250, 130);
  close(before.x, after.x);
  close(before.y, after.y);
});

test('zoom is clamped at both ends', () => {
  let vp = createViewport({ width: 100, height: 100 });
  for (let i = 0; i < 50; i++) vp = zoomAt(vp, 50, 50, 1.5);
  assert.equal(vp.zoom, MAX_ZOOM);
  for (let i = 0; i < 80; i++) vp = zoomAt(vp, 50, 50, 1 / 1.5);
  assert.equal(vp.zoom, MIN_ZOOM);
});

test('pan moves the screen origin', () => {
  const vp = panBy(createViewport({ width: 10, height: 10 }), 15, -5);
  assert.deepEqual(toScreen(vp, 0, 0), { x: 15, y: -5 });
});

test('fitBox centres the box and uses the largest zoom that fits', () => {
  const vp = fitBox(createViewport({ width: 504, height: 304 }), {
    minX: 0,
    minY: 0,
    maxX: 200,
    maxY: 100,
  });
  // Available 456 x 256 after 24 px padding: 456/200 = 2.28, 256/100 = 2.56.
  close(vp.zoom, 2.28);
  const centre = toScreen(vp, 100, 50);
  close(centre.x, 252);
  close(centre.y, 152);
});

test('pixel distances convert to vector units at the current zoom', () => {
  const vp = createViewport({ width: 10, height: 10, zoom: 40 });
  close(pxToVector(vp, 8), 0.2);
});

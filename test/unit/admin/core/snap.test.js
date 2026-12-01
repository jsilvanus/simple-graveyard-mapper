import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  closestPointOnSegment,
  snapPoint,
  snapToGrid,
} from '../../../../src/web/admin/core/snap.js';

test('closest point on a segment clamps to the ends', () => {
  const a = { x: 0, y: 0 };
  const b = { x: 10, y: 0 };
  assert.deepEqual(closestPointOnSegment({ x: 4, y: 3 }, a, b), { x: 4, y: 0 });
  assert.deepEqual(closestPointOnSegment({ x: -5, y: 1 }, a, b), { x: 0, y: 0 });
  assert.deepEqual(closestPointOnSegment({ x: 14, y: 1 }, a, b), { x: 10, y: 0 });
});

test('grid snap rounds to the nearest grid node', () => {
  assert.deepEqual(snapToGrid({ x: 12.4, y: 7.6 }, 5), { x: 10, y: 10 });
});

test('vertex beats edge beats grid', () => {
  const scene = {
    zoom: 1,
    vertices: [{ x: 10, y: 10 }],
    segments: [{ a: { x: 0, y: 10 }, b: { x: 20, y: 10 } }],
  };
  const opts = { grid: true, gridSize: 1, radiusPx: 3 };
  assert.equal(snapPoint({ x: 10.5, y: 10.5 }, scene, opts).kind, 'vertex');
  assert.equal(snapPoint({ x: 5, y: 10.5 }, scene, opts).kind, 'edge');
  const gridOnly = snapPoint({ x: 30.2, y: 30.7 }, scene, opts);
  assert.equal(gridOnly.kind, 'grid');
  assert.deepEqual({ x: gridOnly.x, y: gridOnly.y }, { x: 30, y: 31 });
});

test('snap radius is in screen pixels, so it scales with zoom', () => {
  const vertices = [{ x: 0, y: 0 }];
  // 8 px at 1x zoom is 8 units: 7 units away snaps.
  assert.equal(snapPoint({ x: 7, y: 0 }, { zoom: 1, vertices }).kind, 'vertex');
  // At 4000% (zoom 40) the same 7 units are 280 px away: no snap.
  assert.equal(snapPoint({ x: 7, y: 0 }, { zoom: 40, vertices }).kind, null);
  // 0.1 units away at 4000% (4 px) snaps.
  assert.equal(snapPoint({ x: 0.1, y: 0 }, { zoom: 40, vertices }).kind, 'vertex');
});

test('toggles turn each kind off', () => {
  const scene = { zoom: 1, vertices: [{ x: 0, y: 0 }] };
  assert.equal(snapPoint({ x: 0.5, y: 0 }, scene, { vertices: false }).kind, null);
});

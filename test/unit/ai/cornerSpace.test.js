import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  bgToCrop,
  bgToMap,
  cropToBg,
  cropToMap,
  mapToBg,
  mapToCrop,
} from '../../../src/web/admin/editor/cornerSpace.js';

// Real numbers: the section 1 test box's find crop (half size) and a read crop (full size),
// and an item whose background is scaled and offset on the map.
const FIND = { x: 3296, y: 3140, width: 1520, height: 1520, scale: 0.5 };
const READ = { x: 3800, y: 3520, width: 640, height: 520, scale: 1 };
const ITEM = { dx: 120.5, dy: -43.25, scale: 1.7 };
const NEAR = (a, b) => Math.abs(a - b) < 1e-9;

describe('corner spaces round-trip', () => {
  for (const [name, crop] of [
    ['find half size', FIND],
    ['read full size', READ],
  ]) {
    it(`crop -> map -> crop returns the same pixel (${name})`, () => {
      for (const p of [
        { x: 0, y: 0 },
        { x: 137.25, y: 509.5 },
        { x: crop.width, y: crop.height },
      ]) {
        const m = cropToMap(ITEM, crop, p);
        const back = mapToCrop(ITEM, crop, m);
        assert.ok(NEAR(back.x, p.x) && NEAR(back.y, p.y), `${back.x},${back.y} vs ${p.x},${p.y}`);
      }
    });
  }

  it('the crop origin is background (crop.x, crop.y)', () => {
    assert.deepEqual(cropToBg(FIND, { x: 0, y: 0 }), { x: FIND.x, y: FIND.y });
  });

  it('a half-size pixel is two background pixels', () => {
    assert.deepEqual(cropToBg(FIND, { x: 10, y: 20 }), { x: FIND.x + 20, y: FIND.y + 40 });
    assert.deepEqual(bgToCrop(FIND, { x: FIND.x + 20, y: FIND.y + 40 }), { x: 10, y: 20 });
  });

  it('background and map units round-trip with scale and offset', () => {
    const b = { x: 4000.5, y: 3600.25 };
    const back = mapToBg(ITEM, bgToMap(ITEM, b));
    assert.ok(NEAR(back.x, b.x) && NEAR(back.y, b.y));
  });

  it('matches the server: the known row at (bg) lands at ((bg - crop.x) * scale) in crop px', () => {
    // knownRowsForCrop: Math.round((x - crop.x) * crop.scale); here exact, so the same number.
    const bgX = FIND.x + 300;
    assert.equal(bgToCrop(FIND, { x: bgX, y: FIND.y }).x, (bgX - FIND.x) * FIND.scale);
  });
});

import { nearestCorner } from '../../../src/web/admin/editor/cornerSpace.js';

describe('a handle finds its item corner by position', () => {
  it('a row measured into another order: the handle on (40,60) moves the item corner at (40,60)', () => {
    // The item after measuring with first grave on the right: p0 moved, so the order is rotated.
    const item = [
      { x: 20, y: 50 },
      { x: 40, y: 220 },
      { x: 40, y: 60 },
      { x: 960, y: 60 },
    ];
    assert.equal(nearestCorner(item, { x: 40, y: 60 }), 2);
    assert.equal(nearestCorner(item, { x: 960, y: 220 }), 3);
  });
});

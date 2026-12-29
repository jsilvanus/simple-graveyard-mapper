import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { graveLinesOf } from '../../../src/web/admin/editor/cornerSpace.js';

// A start-oriented row on the map: 300 map units long along c0-c1, 100 across, at scale 2.
const GEO = { dx: 50, dy: 20, scale: 2 };
const ITEM = {
  corners: [
    { x: 50, y: 20 },
    { x: 650, y: 20 },
    { x: 650, y: 220 },
    { x: 50, y: 220 },
  ],
  widths: ['100', '50', '150'],
};

describe('grave divisions', () => {
  it('a row of three graves has two divisions, at 1/3 and at 1/2 of the way the widths say', () => {
    const lines = graveLinesOf(ITEM, GEO);
    assert.equal(lines.length, 2);
    // Cumulative shares: 100/300 and 150/300. The segments are background px: the row runs 0..300 along x.
    assert.ok(Math.abs(lines[0].a.x - 100) < 1e-9 && Math.abs(lines[0].b.x - 100) < 1e-9);
    assert.ok(Math.abs(lines[1].a.x - 150) < 1e-9 && Math.abs(lines[1].b.x - 150) < 1e-9);
  });

  it('a division runs across the row, from the long side c0-c1 to c3-c2', () => {
    const [first] = graveLinesOf(ITEM, GEO);
    assert.equal(Math.round(first.a.y), 0);
    assert.equal(Math.round(first.b.y), 100);
  });

  it('no widths, or one grave, gives no divisions', () => {
    assert.deepEqual(graveLinesOf({ ...ITEM, widths: [] }, GEO), []);
    assert.deepEqual(graveLinesOf({ ...ITEM, widths: ['300'] }, GEO), []);
  });

  it('the unit of the widths does not matter, only their ratio', () => {
    const a = graveLinesOf(ITEM, GEO);
    const b = graveLinesOf({ ...ITEM, widths: ['1', '0.5', '1.5'] }, GEO);
    assert.deepEqual(a, b);
  });
});

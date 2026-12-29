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

describe('grave divisions with the long side in another place', () => {
  it('an unknown start with the long sides across the corners: the lines still run across the row', () => {
    // The review's example: long sides are c0-c3 and c1-c2 (x = 40 and 960 in map units).
    const item = {
      corners: [
        { x: 40, y: 60 },
        { x: 40, y: 220 },
        { x: 960, y: 220 },
        { x: 960, y: 60 },
      ],
      widths: ['1', '1'],
    };
    const [line] = graveLinesOf(item, { dx: 0, dy: 0, scale: 1 });
    // A division across the row is vertical here: its two ends share x.
    assert.ok(Math.abs(line.a.x - line.b.x) < 1e-9, `${line.a.x} vs ${line.b.x}`);
  });
});

it('the divisions start at the chosen start edge, for each start', () => {
  // Long sides (300 px) are edges 0 and 2; the short ones (60 px) edges 1 and 3. Widths 100/50/150
  // run from the start edge, so the first division is 1/3 of the way from the start side.
  const base = [
    { x: 0, y: 0 },
    { x: 300, y: 0 },
    { x: 300, y: 60 },
    { x: 0, y: 60 },
  ];
  const widths = [100, 50, 150];
  // Start on edge 3 (the left end, corners 3 and 0): the first division is at x 100.
  const [left] = graveLinesOf(
    { corners: base, widths, ends: { start: 3, end: 1 } },
    { dx: 0, dy: 0, scale: 1 },
  );
  assert.equal(left.a.x, 100);
  assert.equal(left.a.y, 0);
  // Start on edge 1 (the right end, corners 1 and 2): the first division is at x 200, from the right.
  const [right] = graveLinesOf(
    { corners: base, widths, ends: { start: 1, end: 3 } },
    { dx: 0, dy: 0, scale: 1 },
  );
  assert.equal(right.a.x, 200);
  assert.equal(right.a.y, 60);
  assert.equal(right.b.x, 200);
  assert.equal(right.b.y, 0);
});

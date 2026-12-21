import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectCellsInRect,
  detectCellsByColumns,
  regulariseRow,
} from '../../../../src/web/admin/core/graveRectDetect.js';

// Synthetic row: 5 cells, 20x40 px, outlined, with a digit-like blob inside cell 3.
function syntheticRow() {
  const w = 130,
    h = 60;
  const g = new Uint8Array(w * h).fill(245);
  const setDark = (x, y) => {
    g[y * w + x] = 20;
  };
  for (let c = 0; c <= 5; c++) for (let y = 10; y <= 50; y++) setDark(10 + c * 20, y);
  for (let x = 10; x <= 110; x++) {
    setDark(x, 10);
    setDark(x, 50);
  }
  // digit blob inside cell 3 (x 50..70): a 4x6 dark square
  for (let y = 25; y < 31; y++) for (let x = 56; x < 60; x++) setDark(x, y);
  return { g, w, h };
}

test('finds every cell in a row, including the one with a digit inside', () => {
  const { g, w, h } = syntheticRow();
  const boxes = detectCellsInRect(
    g,
    w,
    h,
    { left: 5, top: 5, width: 120, height: 50 },
    { margin: 0 },
  );
  assert.equal(boxes.length, 5);
});

test('ignores cells outside the rectangle', () => {
  const { g, w, h } = syntheticRow();
  const boxes = detectCellsInRect(
    g,
    w,
    h,
    { left: 5, top: 5, width: 50, height: 50 },
    { margin: 0 },
  );
  assert.equal(boxes.length, 2);
});

test('column dividers split one row into cells, even with a gap in the outer edge', () => {
  const { g, w, h } = syntheticRow();
  // open the bottom edge of cell 1 so the flood-fill method would leak
  for (let x = 12; x < 28; x++) g[50 * w + x] = 245;
  const boxes = detectCellsByColumns(g, w, h, { left: 5, top: 5, width: 120, height: 50 });
  assert.equal(boxes.length, 5);
});

test('regulariseRow merges a sliver into its neighbour', () => {
  const cells = [
    { x: 0, y: 0, w: 25, h: 40, area: 1000 },
    { x: 26, y: 0, w: 4, h: 40, area: 160 },
    { x: 31, y: 0, w: 25, h: 40, area: 1000 },
  ];
  const out = regulariseRow(cells);
  assert.equal(out.length, 2);
  assert.equal(out[0].w, 30);
});

test('regulariseRow reaches an expected count', () => {
  const cells = [
    { x: 0, y: 0, w: 25, h: 40, area: 1000 },
    { x: 26, y: 0, w: 25, h: 40, area: 1000 },
    { x: 52, y: 0, w: 50, h: 40, area: 2000 },
  ];
  assert.equal(regulariseRow(cells, 4).length, 4);
  assert.equal(regulariseRow(cells, 3).length, 3);
});

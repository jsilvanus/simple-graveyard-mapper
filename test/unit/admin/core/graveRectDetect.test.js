import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  columnDividers,
  estimateGraveCount,
  detectCellsInRect,
  detectCellsByColumns,
  fitGraveRow,
  regulariseRow,
  straightenGray,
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

test('fitGraveRow puts each inner line on its divider and keeps the count', () => {
  // 20 graves, dividers 46 px apart, the first at 36 (the rectangle starts 10 px inside the outline)
  const dividers = Array.from({ length: 19 }, (_, k) => 36 + 46 * k + 0.5);
  const fit = fitGraveRow(dividers, 900, 20);
  assert.equal(fit.lines.length, 19);
  assert.deepEqual(fit.unclear, []);
  fit.lines.forEach((x, k) => assert.ok(Math.abs(x - (36 + 46 * k + 0.5)) < 1, `line ${k + 1}`));
});

test('fitGraveRow flags a line with no divider as unclear and keeps the grid', () => {
  // 7 graves at 46 px; the divider between graves 3 and 4 (at 174) is missing
  const dividers = [36, 82, 128, 220, 266, 312];
  const fit = fitGraveRow(dividers, 322, 7);
  assert.equal(fit.lines.length, 6);
  assert.deepEqual(fit.unclear, [4]);
  assert.ok(Math.abs(fit.lines[4] - 220) < 1 && Math.abs(fit.lines[3] - 174) < 15);
});

test('fitGraveRow is not pulled off the dividers by a symbol', () => {
  // 20 graves; a symbol at 15 px from line 9's divider is strong-ish, but the true divider is strong too
  const truth = Array.from({ length: 19 }, (_, k) => 36 + 46 * k);
  const candidates = [
    ...truth.map((x) => ({ x, strength: 0.95 })),
    { x: truth[8] + 15, strength: 0.6 },
  ];
  const fit = fitGraveRow(candidates, 900, 20);
  assert.deepEqual(fit.unclear, []);
  fit.lines.forEach((x, k) => assert.ok(Math.abs(x - truth[k]) < 1, `line ${k + 1}`));
});

test('straightenGray keeps a horizontal row as it is', () => {
  const w = 40,
    h = 20;
  const gray = new Uint8Array(w * h).fill(200);
  gray[5 * w + 10] = 0;
  const out = straightenGray(gray, w, h, { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, 40, 20);
  assert.equal(out[5 * 40 + 10], 0);
  assert.equal(out[0], 200);
});

test('columnDividers finds the dark columns of a synthetic row', () => {
  const w = 130,
    h = 60;
  const gray = new Uint8Array(w * h).fill(255);
  for (const x of [20, 60, 100]) for (let y = 0; y < h; y++) gray[y * w + x] = 0;
  const found = columnDividers(gray, w, h, { left: 0, top: 0, width: w, height: h });
  assert.deepEqual(found.map(Math.round), [20, 60, 100]);
});

test('estimateGraveCount counts a row with regular dividers', () => {
  const dividers = [100, 200, 300, 400].map((x) => ({ x, strength: 0.9 }));
  assert.equal(estimateGraveCount(dividers, 500), 5);
});

test('estimateGraveCount ignores outline candidates near the ends and one divider seen twice', () => {
  const dividers = [
    { x: 3, strength: 0.9 },
    { x: 100, strength: 0.7 },
    { x: 102, strength: 0.9 },
    { x: 200, strength: 0.8 },
    { x: 300, strength: 0.8 },
    { x: 400, strength: 0.8 },
    { x: 497, strength: 0.9 },
  ];
  assert.equal(estimateGraveCount(dividers, 500), 5);
});

test('estimateGraveCount gives no count when a divider is missing or none is clear', () => {
  const missing = [100, 200, 400].map((x) => ({ x, strength: 0.9 }));
  assert.equal(estimateGraveCount(missing, 500), null);
  assert.equal(estimateGraveCount([], 500), null);
});

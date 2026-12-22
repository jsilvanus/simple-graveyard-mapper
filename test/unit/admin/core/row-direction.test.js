import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rowFrame,
  runsAgainstAxis,
  widthsFromLines,
} from '../../../../src/web/admin/core/graveRectDetect.js';
import { getGraveLayout } from '../../../../src/web/admin/core/graveOps.js';

// A 100 x 10 row. Dividers at 1/6 and 1/2 of its length, measured from its left end (x = 0).
const RECT = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 10 },
  { x: 0, y: 10 },
];
const LINES = [100 / 6, 50];
const COUNT = 3;

/**
 * Physical x of each divider, given where the stored start is and which way the widths run.
 * Widths are shares of COUNT × 2.1, as the editor stores them.
 */
function physicalLines(startX, dirX, widths) {
  const xs = [];
  let at = startX;
  for (const w of widths.slice(0, -1)) {
    at += dirX * ((w / (COUNT * 2.1)) * 100);
    xs.push(at);
  }
  return xs;
}

test('T24 dividers at 1/6 and 1/2 give the same physical lines when stored 1/3 and 3/1', () => {
  // Stored 1/3: the start is the left end and the row runs to the right.
  const axisA = { x: 1, y: 0 };
  const frameA = rowFrame(RECT, axisA);
  assert.equal(runsAgainstAxis(frameA, axisA), false);
  const widthsA = widthsFromLines(LINES, frameA.outW, COUNT, runsAgainstAxis(frameA, axisA));
  const linesA = physicalLines(0, 1, widthsA);

  // Stored 3/1: the start is the right end, so the widths are reversed.
  const axisB = { x: -1, y: 0 };
  const frameB = rowFrame(RECT, axisB);
  assert.equal(runsAgainstAxis(frameB, axisB), true);
  const widthsB = widthsFromLines(LINES, frameB.outW, COUNT, runsAgainstAxis(frameB, axisB));
  const linesB = physicalLines(100, -1, widthsB);

  // Stored 3/1 lists the lines from its own start, so compare the sets of positions.
  const sortedA = [...linesA].sort((p, q) => p - q);
  const sortedB = [...linesB].sort((p, q) => p - q);
  assert.equal(sortedA.length, 2);
  for (let i = 0; i < 2; i += 1) {
    assert.ok(
      Math.abs(sortedA[i] - sortedB[i]) < 0.01,
      `line ${i}: ${sortedA[i]} vs ${sortedB[i]}`,
    );
  }
  assert.ok(Math.abs(linesA[0] - 100 / 6) < 0.01);
  assert.ok(Math.abs(linesA[1] - 50) < 0.01);
});

test('the frame runs along the side better aligned with the stored axis', () => {
  // A tall row: the vertical sides are longer, but the stored axis points along the top.
  const tall = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 100 },
    { x: 0, y: 100 },
  ];
  const withoutAxis = rowFrame(tall);
  assert.deepEqual(withoutAxis.u, { x: 0, y: 1 });
  const withAxis = rowFrame(tall, { x: 1, y: 0 });
  assert.deepEqual(withAxis.u, { x: 1, y: 0 });
});

/** A row element with stored ends and grave count, as getGraveLayout reads them. */
function rowWith(points, start, end, count) {
  const attrs = {
    id: 'row-concave',
    points,
    'data-section': 'I',
    'data-line': '1',
    'data-start': String(start),
    'data-end': String(end),
    'data-grave-count': String(count),
    'data-grave-widths': '',
  };
  return { getAttribute: (name) => attrs[name] ?? null };
}

/** Shoelace area of a polygon given as [x, y] pairs. */
function area(pts) {
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

test('a concave row with stored ends: its four graves cover the row, area 35', () => {
  // Corners 0,0 5,0 10,0 4,3 0,10 0,5: a concave row of area 35.
  const points = '0,0 5,0 10,0 4,3 0,10 0,5';
  assert.equal(
    area([
      [0, 0],
      [5, 0],
      [10, 0],
      [4, 3],
      [0, 10],
      [0, 5],
    ]),
    35,
  );
  const graves = getGraveLayout(rowWith(points, 0, 3, 4), 4).graves;
  assert.equal(graves.length, 4);
  const total = graves.reduce((sum, g) => sum + area(g.points.map((p) => [p.x, p.y])), 0);
  assert.ok(Math.abs(total - 35) < 0.01, `areas sum to ${total}`);
});

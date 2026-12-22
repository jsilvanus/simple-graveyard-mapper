import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../../../src/shared/svg/index.js';
import { getGraveLayout, loadGraveWidthsFromRow } from '../../../../src/shared/svg/index.js';
import { rowAxis, sideMidpoint, storedRowEnds } from '../../../../src/shared/svg/rowEnds.js';
import { createHistory } from '../../../../src/web/admin/core/commands.js';
import {
  getPoints,
  resolve,
  setAttributesCommand,
} from '../../../../src/web/admin/core/editOps.js';
import {
  createRowCommand,
  flipRowCommand,
  rotateRowEdgesCommand,
  setGraveStartEdgeCommand,
} from '../../../../src/web/admin/core/lineOps.js';
import {
  rowDetectCorners,
  rowFrame,
  runsAgainstAxis,
  widthsFromLines,
} from '../../../../src/web/admin/core/graveRectDetect.js';

const BASE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
  <g data-layer="sections" data-visible-default="true" data-sort="1">
    <polygon id="s-II" data-kind="section" data-section="II" points="0,0 500,0 500,500 0,500"/>
  </g>
  <g data-layer="lines" data-visible-default="true" data-sort="2"/>
  <g data-layer="graves" data-visible-default="false" data-sort="3"/>
  <g data-layer="buildings" data-visible-default="true" data-sort="4"/>
  <g data-layer="statues" data-visible-default="true" data-sort="5"/>
  <g data-layer="paths" data-visible-default="true" data-sort="6"/>
</svg>`;

const COUNT = 3;
/** Uneven on purpose: a turned or mis-ordered width list changes where the dividers fall. */
const WIDTHS = [1, 3, 2];
const EPS = 1e-6;
const TILTS = [0, 30, 90, 200];

/** Base shapes, in degrees-free coordinates (tilted later). */
const RECT = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 10 },
  { x: 0, y: 10 },
];
const TRAPEZOID = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 86, y: 10 },
  { x: 14, y: 10 },
];
/** A 100 x 10 row with a middle point on each short side. */
const SIX = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 5 },
  { x: 100, y: 10 },
  { x: 0, y: 10 },
  { x: 0, y: 5 },
];
/** Not four-sided: a bump on the long side, too far from the side to be a middle point. */
const BUMPED = [
  { x: 0, y: 0 },
  { x: 50, y: -4 },
  { x: 100, y: 0 },
  { x: 100, y: 10 },
  { x: 0, y: 10 },
];

function rot(p, deg) {
  const t = (deg * Math.PI) / 180;
  return { x: p.x * Math.cos(t) - p.y * Math.sin(t), y: p.x * Math.sin(t) + p.y * Math.cos(t) };
}

function tilted(shape, deg) {
  return shape.map((p) => rot(p, deg));
}

/** Every drawing order: start at each point, then wind either way. Eight for a four-point row. */
function drawingOrders(shape) {
  const n = shape.length;
  const orders = [];
  for (let k = 0; k < n; k++) {
    const forward = Array.from({ length: n }, (_, i) => shape[(k + i) % n]);
    orders.push(forward, [forward[0], ...forward.slice(1).reverse()]);
  }
  return orders;
}

function drawRow(points) {
  const doc = parse(BASE);
  const history = createHistory();
  const command = createRowCommand(doc, { section: 'II', line: 12, points });
  history.execute(command, doc);
  const row = resolve(doc, command.id);
  row.setAttribute('data-grave-count', String(COUNT));
  row.setAttribute('data-grave-widths', WIDTHS.join(','));
  return { doc, history, row, id: command.id, executed: 1 };
}

function run(ctx, command) {
  ctx.history.execute(command, ctx.doc);
  ctx.executed += 1;
}

function undoAll(ctx) {
  for (let i = 0; i < ctx.executed; i++) ctx.history.undo(ctx.doc);
  ctx.executed = 0;
}

const ATTRIBUTES = ['data-start', 'data-end', 'data-ends', 'data-grave-widths'];
function snapshot(row) {
  return ATTRIBUTES.map((name) => row.getAttribute(name));
}

function layout(row) {
  return getGraveLayout(row, COUNT, loadGraveWidthsFromRow(row, COUNT)).graves;
}

function same(p, q, tolerance = EPS) {
  return Math.hypot(p.x - q.x, p.y - q.y) < tolerance;
}

function sameSegment(a, b, tolerance = EPS) {
  return (
    (same(a[0], b[0], tolerance) && same(a[1], b[1], tolerance)) ||
    (same(a[0], b[1], tolerance) && same(a[1], b[0], tolerance))
  );
}

/** The vertices of a polygon without repeats (clipping can repeat a corner). */
function uniquePoints(points) {
  const result = [];
  for (const p of points) if (!result.some((q) => same(p, q))) result.push(p);
  return result;
}

/** The physical dividing lines: the shared border of each pair of neighbouring graves. */
function dividers(graves) {
  const lines = [];
  for (let i = 0; i + 1 < graves.length; i++) {
    const shared = uniquePoints(graves[i].points).filter((p) =>
      graves[i + 1].points.some((q) => same(p, q)),
    );
    assert.equal(shared.length, 2, `graves ${i + 1} and ${i + 2} share ${shared.length} points`);
    lines.push(shared);
  }
  return lines;
}

function assertSameLines(actual, expected, label, tolerance = EPS) {
  assert.equal(actual.length, expected.length, `${label}: divider count`);
  for (const line of expected) {
    assert.ok(
      actual.some((other) => sameSegment(line, other, tolerance)),
      `${label}: a divider moved (${JSON.stringify(line)})`,
    );
  }
}

/** The area-weighted centre of a grave polygon. A repeated corner adds no area, so it does not move this. */
function centroid(points) {
  let area = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const cross = a.x * b.y - b.x * a.y;
    area += cross;
    x += (a.x + b.x) * cross;
    y += (a.y + b.y) * cross;
  }
  if (Math.abs(area) < EPS) return uniquePoints(points)[0];
  return { x: x / (3 * area), y: y / (3 * area) };
}

function byPlace(graves, place) {
  const grave = graves.find((g) => g.place === String(place));
  assert.ok(grave, `place ${place} exists`);
  return centroid(grave.points);
}

/**
 * After a change of numbering, place p lies where place COUNT + 1 - p was. Clipped
 * (not four-sided) rows can leave a sliver of about 0.005 units at a corner; its area is
 * negligible, so the area centroid is still exact to about 1e-3 and those pass 0.05.
 */
function assertNumbersReversed(before, after, label, tolerance = EPS) {
  for (let p = 1; p <= COUNT; p++) {
    const now = byPlace(after, p);
    const was = byPlace(before, COUNT + 1 - p);
    assert.ok(
      same(now, was, tolerance),
      `${label}: place ${p} is not where place ${COUNT + 1 - p} was`,
    );
  }
}

function assertSameNumbers(before, after, label) {
  for (let p = 1; p <= COUNT; p++) {
    assert.ok(same(byPlace(after, p), byPlace(before, p)), `${label}: place ${p} moved`);
  }
}

/** Asserts that a change keeps every divider and reverses the numbers, then undoes it. */
function assertFlipLike(ctx, command, label, tolerance = EPS) {
  const beforeGraves = layout(ctx.row);
  const beforeLines = dividers(beforeGraves);
  const beforeSnapshot = snapshot(ctx.row);
  run(ctx, command);
  const afterGraves = layout(ctx.row);
  assertSameLines(dividers(afterGraves), beforeLines, label);
  assertNumbersReversed(beforeGraves, afterGraves, label, tolerance);
  undoAll(ctx);
  assert.deepEqual(snapshot(ctx.row), beforeSnapshot, `${label}: undo restores attributes`);
  assertSameLines(dividers(layout(ctx.row)), beforeLines, `${label}: after undo`);
}

// 1. Four-sided rows: every drawing order, both windings, several tilts.
for (const deg of TILTS) {
  const shape = tilted(RECT, deg);
  for (const [order, points] of drawingOrders(shape).entries()) {
    const label = `rect tilt ${deg} order ${order}`;

    test(`${label}: flip keeps the dividers and turns the numbers`, () => {
      const ctx = drawRow(points);
      assertFlipLike(ctx, flipRowCommand(ctx.doc, ctx.id), label);
    });

    test(`${label}: the number button on the old end keeps the dividers`, () => {
      const ctx = drawRow(points);
      const oldEnd = Number(ctx.row.getAttribute('data-end'));
      assertFlipLike(ctx, setGraveStartEdgeCommand(ctx.doc, ctx.id, oldEnd), label);
    });

    test(`${label}: two rotates start from the other end and keep the dividers`, () => {
      const ctx = drawRow(points);
      const beforeGraves = layout(ctx.row);
      const beforeLines = dividers(beforeGraves);
      run(ctx, rotateRowEdgesCommand(ctx.doc, ctx.id));
      run(ctx, rotateRowEdgesCommand(ctx.doc, ctx.id));
      const afterGraves = layout(ctx.row);
      assertSameLines(dividers(afterGraves), beforeLines, label);
      assertNumbersReversed(beforeGraves, afterGraves, label);
      undoAll(ctx);
    });

    test(`${label}: long side, then the other short end keeps the dividers`, () => {
      const ctx = drawRow(points);
      const beforeGraves = layout(ctx.row);
      const beforeLines = dividers(beforeGraves);
      const start = Number(ctx.row.getAttribute('data-start'));
      run(ctx, setGraveStartEdgeCommand(ctx.doc, ctx.id, (start + 1) % 4));
      run(ctx, setGraveStartEdgeCommand(ctx.doc, ctx.id, (start + 2) % 4));
      assert.equal(Number(ctx.row.getAttribute('data-start')), (start + 2) % 4);
      const afterGraves = layout(ctx.row);
      assertSameLines(dividers(afterGraves), beforeLines, label);
      assertNumbersReversed(beforeGraves, afterGraves, label);
      undoAll(ctx);
    });

    test(`${label}: four rotates give back the original widths and numbers`, () => {
      const ctx = drawRow(points);
      const beforeGraves = layout(ctx.row);
      const beforeSnapshot = snapshot(ctx.row);
      for (let i = 0; i < 4; i++) run(ctx, rotateRowEdgesCommand(ctx.doc, ctx.id));
      // Rotating marks the ends as 'manual', so only the ends and widths must come back.
      const [start, end, , widths] = snapshot(ctx.row);
      assert.deepEqual(
        [start, end, widths],
        [beforeSnapshot[0], beforeSnapshot[1], beforeSnapshot[3]],
      );
      assertSameNumbers(beforeGraves, layout(ctx.row), label);
      undoAll(ctx);
      assert.deepEqual(snapshot(ctx.row), beforeSnapshot);
    });
  }
}

// 2. Trapezoid, six-point row and a row that is not four-sided: flip and the old-end button.
for (const [name, base] of [
  ['trapezoid', TRAPEZOID],
  ['six-point', SIX],
  ['not four-sided', BUMPED],
]) {
  for (const deg of [0, 30]) {
    const shape = tilted(base, deg);
    for (const [order, points] of drawingOrders(shape).entries()) {
      const label = `${name} tilt ${deg} order ${order}`;

      test(`${label}: flip keeps the dividers and turns the numbers`, () => {
        const ctx = drawRow(points);
        assertFlipLike(ctx, flipRowCommand(ctx.doc, ctx.id), label, 0.05);
      });

      test(`${label}: the button on the old end keeps the dividers`, () => {
        const ctx = drawRow(points);
        const oldEnd = Number(ctx.row.getAttribute('data-end'));
        assertFlipLike(ctx, setGraveStartEdgeCommand(ctx.doc, ctx.id, oldEnd), label, 0.05);
      });
    }
  }
}

// 3. Missing data-start / data-end: flip keeps the lines and turns the numbers.
for (const deg of [0, 30]) {
  for (const [order, points] of drawingOrders(tilted(RECT, deg)).entries()) {
    const label = `no stored ends, tilt ${deg} order ${order}`;
    test(`${label}: flip keeps the dividers and turns the numbers`, () => {
      const ctx = drawRow(points);
      ctx.row.removeAttribute('data-start');
      ctx.row.removeAttribute('data-end');
      const beforeGraves = layout(ctx.row);
      const beforeLines = dividers(beforeGraves);
      run(ctx, flipRowCommand(ctx.doc, ctx.id));
      const afterGraves = layout(ctx.row);
      assertSameLines(dividers(afterGraves), beforeLines, label);
      assertNumbersReversed(beforeGraves, afterGraves, label);
      undoAll(ctx);
      assert.equal(ctx.row.getAttribute('data-start'), null);
      assert.equal(ctx.row.getAttribute('data-end'), null);
    });
  }
}

// 4. Detection chain: the dividers are measured on the map, turned into widths, and must
// stay on the same physical lines before and after the start is moved.
const PHYSICAL_X = [100 / 6, 50];
for (const deg of TILTS) {
  for (const [order, points] of drawingOrders(tilted(RECT, deg)).entries()) {
    const label = `detection tilt ${deg} order ${order}`;
    test(`${label}: lines on the map stay on the dividers before and after the start moves`, () => {
      const physical = PHYSICAL_X.map((x) => [rot({ x, y: 0 }, deg), rot({ x, y: 10 }, deg)]);
      const ctx = drawRow(points);
      // Detection: the stored ends give the axis, the frame measures the dividers.
      const stored = storedRowEnds(ctx.row, points);
      const start = sideMidpoint(points, stored.start);
      const end = sideMidpoint(points, stored.end);
      const axis = { x: end.x - start.x, y: end.y - start.y };
      const corners = rowDetectCorners(points);
      const frame = rowFrame(corners, axis);
      const lines = physical
        .map(([a, b]) => {
          const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          return (mid.x - frame.start.x) * frame.u.x + (mid.y - frame.start.y) * frame.u.y;
        })
        .sort((p, q) => p - q);
      const widths = widthsFromLines(lines, frame.outW, COUNT, runsAgainstAxis(frame, axis));
      ctx.row.setAttribute('data-grave-widths', widths.map((w) => w.toFixed(4)).join(','));

      // The stored points are rounded to three decimals and the widths to four, so the
      // lines are within 0.005 of the physical ones (the other tests compare one stored row).
      const TOLERANCE = 0.005;
      assertSameLines(dividers(layout(ctx.row)), physical, `${label}: after detection`, TOLERANCE);

      run(ctx, flipRowCommand(ctx.doc, ctx.id));
      assertSameLines(dividers(layout(ctx.row)), physical, `${label}: after flip`, TOLERANCE);
      run(ctx, rotateRowEdgesCommand(ctx.doc, ctx.id));
      run(ctx, rotateRowEdgesCommand(ctx.doc, ctx.id));
      assertSameLines(
        dividers(layout(ctx.row)),
        physical,
        `${label}: after two rotates`,
        TOLERANCE,
      );
    });
  }
}

// 5. A new row starts at its left end (top end when upright), whatever the drawing order.
for (const deg of TILTS) {
  for (const [order, points] of drawingOrders(tilted(RECT, deg)).entries()) {
    test(`new row tilt ${deg} order ${order} starts at its left (top) end`, () => {
      const ctx = drawRow(points);
      const ends = storedRowEnds(ctx.row, getPoints(ctx.row));
      const start = sideMidpoint(getPoints(ctx.row), ends.start);
      const end = sideMidpoint(getPoints(ctx.row), ends.end);
      const u = rowAxis(getPoints(ctx.row));
      assert.ok((end.x - start.x) * u.x + (end.y - start.y) * u.y > 0);
    });
  }
}

test('setAttributesCommand is still usable from this test file', () => {
  const ctx = drawRow(RECT);
  const command = setAttributesCommand(ctx.doc, ctx.id, { 'data-grave-count': '2' }, 'test');
  run(ctx, command);
  assert.equal(ctx.row.getAttribute('data-grave-count'), '2');
  undoAll(ctx);
  assert.equal(ctx.row.getAttribute('data-grave-count'), String(COUNT));
});

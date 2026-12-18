import assert from 'node:assert/strict';
import test from 'node:test';

import { parse, serialize } from '../../../src/shared/svg/index.js';
import { pointInPolygon, polygonsOverlap } from '../../../src/shared/svg/geometry.js';
import { createHistory } from '../../../src/web/admin/core/commands.js';
import {
  getPoints,
  setAttributesCommand,
  setPointsCommand,
} from '../../../src/web/admin/core/editOps.js';
import {
  PARALLEL_EDGE_ANGLE_TOLERANCE,
  calculateGravePolygon,
  formatPlace,
  generateGravesForRow,
  getGraveLayout,
  identifyTransverseEdges,
  loadGraveWidthsFromRow,
  normalisePolygonPoints,
  quadrilateralValidationError,
  saveGraveWidthsToRow,
  updateGraveWidths,
} from '../../../src/web/admin/core/graveOps.js';

function row(points = '0,0 10,0 10,2 0,2', widths = '') {
  const attrs = {
    id: 'row-1',
    points,
    'data-section': 'I',
    'data-line': '1',
    'data-grave-widths': widths,
  };
  return { getAttribute: (name) => attrs[name] ?? null };
}

function elementRow(points, extra = {}) {
  const attrs = {
    id: 'row-1',
    points: points.map((point) => `${point.x},${point.y}`).join(' '),
    'data-section': 'I',
    'data-line': '1',
    'data-grave-count': String(extra.count ?? 4),
    'data-start': String(extra.start ?? 0),
    'data-end': String(extra.end ?? 2),
    ...extra,
  };
  return {
    attrs,
    getAttribute: (name) => attrs[name] ?? null,
    setAttribute(name, value) {
      attrs[name] = value;
    },
  };
}

function interpolate(from, to, amount) {
  return {
    x: from.x + (to.x - from.x) * amount,
    y: from.y + (to.y - from.y) * amount,
  };
}

function area(points) {
  const origin = points[0];
  let total = 0;
  for (let index = 1; index < points.length - 1; index++) {
    const current = points[index];
    const next = points[index + 1];
    total +=
      (current.x - origin.x) * (next.y - origin.y) - (next.x - origin.x) * (current.y - origin.y);
  }
  return Math.abs(total) / 2;
}

function close(actual, expected, tolerance = 1e-8) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

function pointClose(actual, expected, tolerance = 1e-8) {
  close(actual.x, expected.x, tolerance);
  close(actual.y, expected.y, tolerance);
}

function onSegment(point, from, to, tolerance = 1e-8) {
  const segmentX = to.x - from.x;
  const segmentY = to.y - from.y;
  const length = Math.hypot(segmentX, segmentY);
  if (!length) return Math.hypot(point.x - from.x, point.y - from.y) <= tolerance;
  const cross = (point.x - from.x) * segmentY - (point.y - from.y) * segmentX;
  const projection = (point.x - from.x) * segmentX + (point.y - from.y) * segmentY;
  return (
    Math.abs(cross) / length <= tolerance &&
    projection >= -tolerance &&
    projection <= length * length + tolerance
  );
}

function containsPointOrBoundary(polygon, point) {
  const scale = Math.max(
    1,
    ...polygon.flatMap((candidate) => [Math.abs(candidate.x), Math.abs(candidate.y)]),
  );
  const tolerance = scale * Number.EPSILON * 32;
  return (
    pointInPolygon(point, polygon) ||
    polygon.some((current, index) =>
      onSegment(point, current, polygon[(index + 1) % polygon.length], tolerance),
    )
  );
}

function exactPoint(polygon, point) {
  return polygon.some((candidate) => candidate.x === point.x && candidate.y === point.y);
}

function assertLayoutInvariants(points, layout) {
  assert.ok(layout.graves.length > 0);
  const originalArea = area(points);
  const graveArea = layout.graves.reduce((sum, grave) => sum + area(grave.points), 0);
  const coordinateScale = Math.max(
    1,
    ...points.flatMap((point) => [Math.abs(point.x), Math.abs(point.y)]),
  );
  const coordinateTolerance = coordinateScale * Number.EPSILON * 32;
  close(graveArea, originalArea, Math.max(1, originalArea) * 1e-8);
  for (const grave of layout.graves) {
    assert.equal(grave.points.length, 4);
    assert.ok(area(grave.points) > 0);
    for (const point of grave.points) {
      assert.equal(containsPointOrBoundary(points, point), true);
    }
  }
  for (let index = 0; index < layout.graves.length - 1; index++) {
    const current = layout.graves[index].points;
    const next = layout.graves[index + 1].points;
    const shared = current.filter((point) => exactPoint(next, point));
    assert.equal(shared.length, 2);
    assert.equal(polygonsOverlap(current, next, coordinateTolerance), false);
  }
}

function parallelogram(angleDegrees, length = 24, width = 2) {
  const angle = (angleDegrees * Math.PI) / 180;
  const a = { x: 0, y: 0 };
  const b = { x: 0, y: width };
  const d = { x: length * Math.cos(angle), y: length * Math.sin(angle) };
  const c = { x: b.x + d.x, y: b.y + d.y };
  return [a, b, c, d];
}

function rectangle(angleDegrees, length = 24, width = 2) {
  const angle = (angleDegrees * Math.PI) / 180;
  const a = { x: 0, y: 0 };
  const b = { x: -width * Math.sin(angle), y: width * Math.cos(angle) };
  const d = { x: length * Math.cos(angle), y: length * Math.sin(angle) };
  const c = { x: b.x + d.x, y: b.y + d.y };
  return [a, b, c, d];
}

test('a one-grave row uses the complete row polygon', () => {
  const [grave] = generateGravesForRow(row(), 1);
  assert.deepEqual(
    grave.points.map(({ x, y }) => [x, y]),
    [
      [0, 0],
      [10, 0],
      [10, 2],
      [0, 2],
    ],
  );
});

test('grave polygons divide the row along its long axis and honor widths', () => {
  const layout = getGraveLayout(row(), 2, [1, 3]);
  assert.equal(layout.graves.length, 2);
  assert.equal(Math.max(...layout.graves[0].points.map((point) => point.x)), 2.5);
  assert.equal(Math.min(...layout.graves[1].points.map((point) => point.x)), 2.5);
});

test('grave boundaries follow the slanted edges of a parallelogram row', () => {
  const attrs = {
    points: '0,0 10,0 13,2 3,2',
    'data-start': '3',
    'data-end': '1',
  };
  const layout = getGraveLayout({ getAttribute: (name) => attrs[name] ?? null }, 2);

  assert.deepEqual(
    layout.graves[0].points.map(({ x, y }) => [x, y]),
    [
      [3, 2],
      [0, 0],
      [5, 0],
      [8, 2],
    ],
  );
  assert.deepEqual(
    layout.graves[1].points.map(({ x, y }) => [x, y]),
    [
      [8, 2],
      [5, 0],
      [10, 0],
      [13, 2],
    ],
  );
});

for (const testCase of [
  { name: 'horizontal rectangle', points: parallelogram(0) },
  {
    name: 'vertical rectangle',
    points: [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 24 },
      { x: 0, y: 24 },
    ],
  },
  { name: 'rotated rectangle', points: rectangle(37) },
  { name: 'parallelogram at 30 degrees', points: parallelogram(30) },
  { name: 'parallelogram at 45 degrees', points: parallelogram(45) },
  { name: 'parallelogram at 70 degrees', points: parallelogram(70) },
]) {
  test(`${testCase.name} uses transverse strips at any rotation`, () => {
    const rowElement = elementRow(testCase.points);
    const layout = getGraveLayout(rowElement, 4);
    assertLayoutInvariants(testCase.points, layout);

    const [a, b, c, d] = testCase.points;
    pointClose(layout.graves[0].points[0], a);
    pointClose(layout.graves[0].points[1], b);
    pointClose(layout.graves.at(-1).points[2], c);
    pointClose(layout.graves.at(-1).points[3], d);
    for (const [index, grave] of layout.graves.entries()) {
      pointClose(grave.points[2], interpolate(b, c, (index + 1) / 4));
      pointClose(grave.points[3], interpolate(a, d, (index + 1) / 4));
    }
  });
}

test('trapezoid ends may have different transverse lengths', () => {
  const points = [
    { x: 0, y: 0 },
    { x: 0, y: 2 },
    { x: 24, y: 3 },
    { x: 24, y: -1 },
  ];
  const layout = getGraveLayout(elementRow(points), 4, [1, 2, 3, 2]);
  assertLayoutInvariants(points, layout);
  pointClose(layout.graves[0].points[0], points[0]);
  pointClose(layout.graves[0].points[1], points[1]);
  pointClose(layout.graves[0].points[2], interpolate(points[1], points[2], 1 / 8));
  pointClose(layout.graves[0].points[3], interpolate(points[0], points[3], 1 / 8));
});

test('a long narrow diagonal row supports 24 grave strips', () => {
  const points = parallelogram(36, 120, 1.8);
  const layout = getGraveLayout(elementRow(points, { count: 24 }), 24);
  assert.equal(layout.graves.length, 24);
  assertLayoutInvariants(points, layout);
  assert.equal(
    layout.graves.every((grave) => grave.points.length === 4),
    true,
  );
});

test('parallel edge validation is scale-independent for long narrow coordinates', () => {
  const points = parallelogram(12, 1_000_000, 0.001).map((point) => ({
    x: point.x + 1_000_000_000,
    y: point.y - 1_000_000_000,
  }));
  const layout = getGraveLayout(elementRow(points), 12);
  assertLayoutInvariants(points, layout);
});

test('slightly imperfect parallel ends are accepted within relative angle tolerance', () => {
  const points = [
    { x: 0, y: 0 },
    { x: 0, y: 2 },
    { x: 24, y: 2 },
    { x: 24.02, y: 0.02 },
  ];
  const selected = identifyTransverseEdges(elementRow(points), points);
  assert.deepEqual([selected.start, selected.end], [0, 2]);
  assert.ok(PARALLEL_EDGE_ANGLE_TOLERANCE > 0.5 * (Math.PI / 180));
  assertLayoutInvariants(points, getGraveLayout(elementRow(points), 6));
});

test('genuinely non-parallel metadata falls back instead of being accepted as strips', () => {
  const points = [
    { x: 0, y: 0 },
    { x: 0, y: 2 },
    { x: 24, y: 4 },
    { x: 24.5, y: 0 },
  ];
  assert.equal(identifyTransverseEdges(null, points), null);
});

test('unequal widths produce exact cumulative shared boundaries', () => {
  const points = parallelogram(55);
  const widths = [1, 3.5, 2, 1.5];
  const layout = getGraveLayout(elementRow(points), widths.length, widths);
  assertLayoutInvariants(points, layout);
  const [a, b, c, d] = points;
  let cumulative = 0;
  for (let index = 0; index < widths.length; index++) {
    const lo = cumulative / 8;
    cumulative += widths[index];
    const hi = cumulative / 8;
    pointClose(layout.graves[index].points[0], interpolate(a, d, lo));
    pointClose(layout.graves[index].points[1], interpolate(b, c, lo));
    pointClose(layout.graves[index].points[2], interpolate(b, c, hi));
    pointClose(layout.graves[index].points[3], interpolate(a, d, hi));
  }
});

test('reversed vertex ordering produces the same physical subdivision', () => {
  const forward = parallelogram(33);
  const reversed = forward.toReversed();
  const forwardLayout = getGraveLayout(elementRow(forward), 3);
  const reversedLayout = getGraveLayout(elementRow(reversed, { start: 2, end: 0 }), 3);
  assertLayoutInvariants(reversed, reversedLayout);
  close(area(reversed), area(forward));
  for (let index = 0; index < forwardLayout.graves.length; index++) {
    close(area(forwardLayout.graves[index].points), area(reversedLayout.graves[index].points));
    const forwardCentre = forwardLayout.graves[index].points.reduce(
      (centre, point) => ({ x: centre.x + point.x / 4, y: centre.y + point.y / 4 }),
      { x: 0, y: 0 },
    );
    const reversedCentre = reversedLayout.graves[index].points.reduce(
      (centre, point) => ({ x: centre.x + point.x / 4, y: centre.y + point.y / 4 }),
      { x: 0, y: 0 },
    );
    pointClose(reversedCentre, forwardCentre);
  }
});

test('reversed numbering direction starts the graves at the configured opposite end', () => {
  const points = parallelogram(40);
  const layout = getGraveLayout(elementRow(points, { start: 2, end: 0 }), 2);
  pointClose(layout.graves[0].points[0], points[2]);
  pointClose(layout.graves[0].points[1], points[3]);
  assert.deepEqual(
    layout.graves.map((grave) => grave.place),
    ['1', '2'],
  );
});

test('degenerate and non-convex quadrilaterals are rejected gracefully', () => {
  const degenerate = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 2, y: 0 },
    { x: 0, y: 1 },
  ];
  const concave = [
    { x: 0, y: 0 },
    { x: 4, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 4 },
  ];
  for (const points of [degenerate, concave]) {
    const layout = getGraveLayout(elementRow(points), 4);
    assert.ok(layout.validationError);
    assert.deepEqual(layout.graves, []);
  }
  assert.match(quadrilateralValidationError(concave), /convex/);
});

test('invalid edge metadata uses valid geometric ends without changing row points', () => {
  const points = parallelogram(61);
  const layout = getGraveLayout(
    elementRow(points, {
      start: 0,
      end: 1,
      'data-entry-edge': 'not-an-index',
      'data-headstone-edge': '99',
    }),
    5,
  );
  assertLayoutInvariants(points, layout);
  pointClose(layout.graves[0].points[0], points[0]);
  pointClose(layout.graves[0].points[1], points[1]);
});

test('changing one stored width preserves the other widths and recalculates every boundary', () => {
  const points = parallelogram(52);
  const rowElement = elementRow(points, {
    count: 4,
    'data-grave-widths': '1,2,3,2',
  });
  const original = updateGraveWidths(rowElement, [1, 2, 3, 2]);
  const updatedPoints = calculateGravePolygon(rowElement, 1, 3);
  assert.ok(updatedPoints);
  const updated = updateGraveWidths(rowElement, [1, 3, 3, 2]);
  assertLayoutInvariants(points, getGraveLayout(rowElement, 4, [1, 3, 3, 2]));
  assert.equal(original[2].points[0].x === updated[2].points[0].x, false);
  pointClose(updated[1].points[0], updatedPoints[0]);
  pointClose(updated[1].points[3], updatedPoints[3]);
});

test('plain row objects retain grave count and width compatibility', () => {
  const points = parallelogram(48);
  const plainRow = {
    points,
    graveCount: 4,
    'data-start': 0,
    'data-end': 2,
    'data-grave-widths': '1,2,3,2',
  };
  assert.equal(updateGraveWidths(plainRow, [1, 2, 3, 2]).length, 4);
  const third = calculateGravePolygon(plainRow, 2, 4);
  assert.ok(third);
  pointClose(third[0], interpolate(points[0], points[3], 3 / 9));
});

test('grave widths and slanted geometry survive save, reload, reselection, undo and redo', () => {
  const doc = parse(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <g data-layer="lines"><polygon id="row-1" data-kind="line" data-section="I" data-line="1"
      data-start="0" data-end="2" data-grave-count="4"
      points="0,0 0,2 20.7846,14 20.7846,12"/></g>
  </svg>`);
  const history = createHistory();
  const rowElement = doc.getElementById('row-1');
  const originalPoints = getPoints(rowElement);
  saveGraveWidthsToRow(rowElement, updateGraveWidths(rowElement, [2, 2, 2, 2]));
  const widths = [1, 2.5, 1.5, 3];
  history.execute(
    setAttributesCommand(doc, 'row-1', { 'data-grave-widths': widths.join(',') }, 'Widths'),
    doc,
  );
  const movedPoints = parallelogram(38);
  history.execute(setPointsCommand(doc, 'row-1', movedPoints, 'Move row'), doc);
  const savedMovedPoints = getPoints(rowElement);
  const expected = getGraveLayout(rowElement, 4, widths);
  assertLayoutInvariants(savedMovedPoints, expected);

  history.undo(doc);
  const undone = getGraveLayout(rowElement, 4, loadGraveWidthsFromRow(rowElement, 4));
  assertLayoutInvariants(originalPoints, undone);
  history.undo(doc);
  assert.deepEqual(loadGraveWidthsFromRow(rowElement, 4), [2, 2, 2, 2]);
  history.redo(doc);
  assert.deepEqual(loadGraveWidthsFromRow(rowElement, 4), widths);
  history.redo(doc);
  const redone = getGraveLayout(rowElement, 4, loadGraveWidthsFromRow(rowElement, 4));
  assert.deepEqual(redone.graves, expected.graves);

  const reloaded = parse(serialize(doc));
  const reselected = reloaded.getElementById('row-1');
  const reloadedLayout = getGraveLayout(reselected, 4, loadGraveWidthsFromRow(reselected, 4));
  assert.deepEqual(reloadedLayout.graves, expected.graves);
});

test('stored grave widths are padded for newly added graves', () => {
  assert.deepEqual(loadGraveWidthsFromRow(row('0,0 1,0 1,1 0,1', '3'), 2), [3, 2.1]);
});

test('grave labels use sequential place numbers', () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(formatPlace), ['1', '2', '3', '4', '5']);
});

test('invalid and repeated row points are removed before layout', () => {
  assert.deepEqual(
    normalisePolygonPoints([
      { x: 0, y: 0 },
      { x: Number.NaN, y: 2 },
      { x: 10, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 2 },
      { x: 0, y: 2 },
      { x: 0, y: 0 },
    ]),
    [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 2 },
      { x: 0, y: 2 },
    ],
  );
});

test('grave numbering follows the configured start and end sides', () => {
  const attrs = {
    points: '0,0 10,0 10,2 0,2',
    'data-start': '1',
    'data-end': '3',
  };
  const reversedRow = { getAttribute: (name) => attrs[name] ?? null };
  const layout = getGraveLayout(reversedRow, 2);

  assert.equal(Math.min(...layout.graves[0].points.map((point) => point.x)), 5);
  assert.equal(Math.max(...layout.graves[0].points.map((point) => point.x)), 10);
  assert.equal(Math.min(...layout.graves[1].points.map((point) => point.x)), 0);
  assert.equal(Math.max(...layout.graves[1].points.map((point) => point.x)), 5);
});

test('grave polygons follow a start side perpendicular to the principal axis', () => {
  const attrs = {
    points: '0,0 10,0 10,2 0,2',
    'data-start': '0',
    'data-end': '2',
  };
  const layout = getGraveLayout({ getAttribute: (name) => attrs[name] ?? null }, 2);

  assert.deepEqual(layout.axis, { x: 0, y: 1 });
  assert.equal(Math.min(...layout.graves[0].points.map((point) => point.y)), 0);
  assert.equal(Math.max(...layout.graves[0].points.map((point) => point.y)), 1);
  assert.equal(Math.min(...layout.graves[1].points.map((point) => point.y)), 1);
  assert.equal(Math.max(...layout.graves[1].points.map((point) => point.y)), 2);
});

test('invalid coordinates cannot desynchronize grave direction edge indices', () => {
  const attrs = {
    points: '0,0 1e999,0 10,0 10,2 0,2',
    'data-start': '0',
    'data-end': '2',
  };
  const layout = getGraveLayout({ getAttribute: (name) => attrs[name] ?? null }, 2);

  assert.deepEqual(layout.axis, { x: 0, y: 1 });
  assert.equal(layout.graves.length, 2);
});

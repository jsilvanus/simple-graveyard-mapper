import assert from 'node:assert/strict';
import test from 'node:test';

import {
  formatPlace,
  generateGravesForRow,
  getGraveLayout,
  loadGraveWidthsFromRow,
  normalisePolygonPoints,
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

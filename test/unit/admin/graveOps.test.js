import assert from 'node:assert/strict';
import test from 'node:test';

import {
  formatPlace,
  generateGravesForRow,
  getGraveLayout,
  loadGraveWidthsFromRow,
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

test('stored grave widths are padded for newly added graves', () => {
  assert.deepEqual(loadGraveWidthsFromRow(row('0,0 1,0 1,1 0,1', '3'), 2), [3, 2.1]);
});

test('grave labels use sequential place numbers', () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4].map(formatPlace),
    ['1', '2', '3', '4', '5'],
  );
});

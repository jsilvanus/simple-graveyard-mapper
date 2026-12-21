import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../../../src/shared/svg/index.js';
import {
  collectRowPieces,
  findRangeOverlap,
  normalizeRowMode,
  parseWholeNumber,
  rangeAttributes,
  rangeFromCount,
  rangeFromEnd,
  rangesOverlap,
  readRowMode,
  sortPieces,
  writeRowMode,
} from '../../../../src/web/admin/core/rowPieces.js';

test('parseWholeNumber accepts integers of at least 1 only', () => {
  assert.equal(parseWholeNumber('1'), 1);
  assert.equal(parseWholeNumber(' 12 '), 12);
  assert.equal(parseWholeNumber(7), 7);
  assert.equal(parseWholeNumber('0'), null);
  assert.equal(parseWholeNumber('-2'), null);
  assert.equal(parseWholeNumber('2.5'), null);
  assert.equal(parseWholeNumber('abc'), null);
  assert.equal(parseWholeNumber(''), null);
  assert.equal(parseWholeNumber(null), null);
});

test('rangeFromCount derives the last place from start and count', () => {
  assert.deepEqual(rangeFromCount('5', '3'), { from: 5, to: 7, count: 3 });
  assert.deepEqual(rangeFromCount('1', '1'), { from: 1, to: 1, count: 1 });
  assert.deepEqual(rangeFromCount('1', '0'), { error: 'rowPieceErrorInteger' });
  assert.deepEqual(rangeFromCount('', '3'), { error: 'rowPieceErrorInteger' });
});

test('rangeFromEnd derives the count from start and last place', () => {
  assert.deepEqual(rangeFromEnd('5', '7'), { from: 5, to: 7, count: 3 });
  assert.deepEqual(rangeFromEnd('4', '4'), { from: 4, to: 4, count: 1 });
  assert.deepEqual(rangeFromEnd('7', '5'), { error: 'rowPieceErrorOrder' });
  assert.deepEqual(rangeFromEnd('x', '5'), { error: 'rowPieceErrorInteger' });
});

test('rangesOverlap treats inclusive ranges', () => {
  assert.equal(rangesOverlap({ from: 1, to: 3 }, { from: 3, to: 5 }), true);
  assert.equal(rangesOverlap({ from: 1, to: 3 }, { from: 4, to: 5 }), false);
  assert.equal(rangesOverlap({ from: 4, to: 9 }, { from: 5, to: 6 }), true);
});

test('findRangeOverlap skips itself and pieces without a range', () => {
  const pieces = [
    { id: 'a', from: 1, to: 5, count: 5 },
    { id: 'b', from: null, to: null, count: 3 },
    { id: 'c', from: 6, to: 9, count: 4 },
  ];
  assert.equal(findRangeOverlap(pieces, 'c', { from: 6, to: 9 }), null);
  assert.equal(findRangeOverlap(pieces, 'c', { from: 5, to: 6 })?.id, 'a');
  assert.equal(findRangeOverlap(pieces, 'a', { from: 2, to: 3 }), null);
  assert.equal(findRangeOverlap(pieces, 'x', { from: 1, to: 1 })?.id, 'a');
});

test('sortPieces orders by first place, unranged pieces last', () => {
  const pieces = [
    { id: 'z', from: null, to: null, count: 2 },
    { id: 'b', from: 9, to: 9, count: 1 },
    { id: 'a', from: 1, to: 4, count: 4 },
  ];
  assert.deepEqual(
    sortPieces(pieces).map((p) => p.id),
    ['a', 'b', 'z'],
  );
  assert.equal(pieces[0].id, 'z', 'input array is not reordered');
});

test('rangeAttributes writes the three place attributes', () => {
  assert.deepEqual(rangeAttributes({ from: 2, to: 4, count: 3 }), {
    'data-place-from': '2',
    'data-place-to': '4',
    'data-grave-count': '3',
  });
});

test('collectRowPieces returns every line piece of one section and line', () => {
  const doc =
    parse(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="lines" data-visible-default="true" data-sort="2">
    <polygon id="r-1" data-kind="line" data-section="II" data-line="4" data-side="single" points="0,0 1,0 1,1" data-place-from="1" data-place-to="3" data-grave-count="3"/>
    <polygon id="r-2" data-kind="row" data-section="II" data-line="4" data-side="single" points="0,2 1,2 1,3" data-place-from="4" data-place-to="6" data-grave-count="3"/>
    <polygon id="r-3" data-kind="line" data-section="II" data-line="5" data-side="single" points="0,4 1,4 1,5"/>
    <polygon id="r-4" data-kind="line" data-section="III" data-line="4" data-side="single" points="0,6 1,6 1,7"/>
  </g>
</svg>`);
  const pieces = collectRowPieces(doc, 'II', 4);
  assert.deepEqual(pieces, [
    { id: 'r-1', from: 1, to: 3, count: 3 },
    { id: 'r-2', from: 4, to: 6, count: 3 },
  ]);
  assert.deepEqual(collectRowPieces(doc, 'II', '5'), [
    { id: 'r-3', from: null, to: null, count: null },
  ]);
});

test('normalizeRowMode defaults to simple', () => {
  assert.equal(normalizeRowMode('advanced'), 'advanced');
  assert.equal(normalizeRowMode('simple'), 'simple');
  assert.equal(normalizeRowMode('weird'), 'simple');
  assert.equal(normalizeRowMode(null), 'simple');
});

test('readRowMode and writeRowMode use the sigma-row-mode key', () => {
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  assert.equal(readRowMode(storage), 'simple');
  writeRowMode(storage, 'advanced');
  assert.equal(store.get('sigma-row-mode'), 'advanced');
  assert.equal(readRowMode(storage), 'advanced');
  writeRowMode(storage, 'nonsense');
  assert.equal(readRowMode(storage), 'simple');
  assert.equal(readRowMode(null), 'simple');
  const throwing = {
    getItem: () => {
      throw new Error('blocked');
    },
  };
  assert.equal(readRowMode(throwing), 'simple');
});

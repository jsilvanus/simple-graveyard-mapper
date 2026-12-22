import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  estimatePlace,
  getGraveLayout,
  index,
  pairRows,
  parse,
  pointInPolygon,
  rowGraves,
} from '../../../src/shared/svg/index.js';
import { placeRange } from '../../../src/shared/svg/placeRange.js';
import { createHistory } from '../../../src/web/admin/core/commands.js';
import { getPoints, resolve } from '../../../src/web/admin/core/editOps.js';
import { flipRowCommand, rowTicks } from '../../../src/web/admin/core/lineOps.js';

const BASE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 120" data-sigma-schema="1">
  <g data-layer="sections" data-visible-default="true" data-sort="1">
    <polygon id="s-II" data-kind="section" data-section="II" points="0,0 300,0 300,120 0,120"/>
  </g>
  <g data-layer="lines" data-visible-default="true" data-sort="2">
    __ROWS__
  </g>
  <g data-layer="graves" data-visible-default="false" data-sort="3"/>
</svg>`;

/** Two pieces of line 1: the first numbers 1..6, the second 7..10 (it starts at x = 100). */
const FIRST = `<polygon id="l-II-1-single" data-kind="line" data-section="II" data-line="1" data-side="single" data-start="3" data-end="1" data-grave-count="6" points="0,0 60,0 60,10 0,10"/>`;
const SECOND = `<polygon id="l-II-1-second" data-kind="line" data-section="II" data-line="1" data-side="single" data-start="3" data-end="1" data-place-from="7" data-grave-count="4" points="100,0 140,0 140,10 100,10"/>`;

function docWith(rows) {
  return parse(BASE.replace('__ROWS__', rows.join('\n    ')));
}

function rowById(doc, id) {
  return resolve(doc, id);
}

function centre(points) {
  const x = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const y = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  return { x, y };
}

function placeCentre(graves, place) {
  const grave = graves.find((g) => g.place === String(place));
  assert.ok(grave, `place ${place} exists`);
  return centre(grave.points);
}

// Item 6: layout, rowGraves and place ranges.
test('a row with no place-from numbers from 1', () => {
  const doc = docWith([FIRST]);
  const row = rowById(doc, 'l-II-1-single');
  const layout = getGraveLayout(row, 6);
  assert.deepEqual(
    layout.graves.map((g) => g.place),
    ['1', '2', '3', '4', '5', '6'],
  );
  assert.deepEqual(
    rowGraves(row).map((g) => g.place),
    ['1', '2', '3', '4', '5', '6'],
  );
});

test('a second piece numbers from its place-from: 7..10 in the layout and in rowGraves', () => {
  const doc = docWith([FIRST, SECOND]);
  const row = rowById(doc, 'l-II-1-second');
  assert.deepEqual(
    getGraveLayout(row, 4).graves.map((g) => g.place),
    ['7', '8', '9', '10'],
  );
  const graves = rowGraves(row);
  assert.deepEqual(
    graves.map((g) => g.place),
    ['7', '8', '9', '10'],
  );
  assert.equal(graves[0].placeIndex, 0);
  assert.deepEqual(placeRange(row), { from: 7, to: 10 });
});

test('a row without a count gives no graves from rowGraves', () => {
  const doc = docWith([
    `<polygon id="l-II-2-single" data-kind="line" data-section="II" data-line="2" data-side="single" data-start="3" data-end="1" points="0,20 60,20 60,30 0,30"/>`,
  ]);
  assert.deepEqual(rowGraves(rowById(doc, 'l-II-2-single')), []);
});

test('a stale data-place-to does not change the count: the count wins', () => {
  const doc = docWith([
    `<polygon id="l-II-3-single" data-kind="line" data-section="II" data-line="3" data-side="single" data-start="3" data-end="1" data-place-from="7" data-place-to="99" data-grave-count="4" points="100,40 140,40 140,50 100,50"/>`,
  ]);
  const row = rowById(doc, 'l-II-3-single');
  assert.deepEqual(placeRange(row), { from: 7, to: 10 });
  assert.deepEqual(
    rowGraves(row).map((g) => g.place),
    ['7', '8', '9', '10'],
  );
});

test('after a flip the second piece still numbers 7..10, and 7 is at the other end', () => {
  const doc = docWith([FIRST, SECOND]);
  const history = createHistory();
  const row = rowById(doc, 'l-II-1-second');
  const before = placeCentre(rowGraves(row), 7);
  history.execute(flipRowCommand(doc, 'l-II-1-second'), doc);
  const after = rowGraves(rowById(doc, 'l-II-1-second'));
  assert.deepEqual(
    after.map((g) => g.place),
    ['7', '8', '9', '10'],
  );
  const flipped = placeCentre(after, 7);
  assert.ok(Math.abs(flipped.x - 135) < 1e-6, `place 7 at x ${flipped.x}`);
  assert.ok(Math.abs(before.x - 105) < 1e-6, `place 7 was at x ${before.x}`);
  // The other piece is untouched.
  assert.deepEqual(
    rowGraves(rowById(doc, 'l-II-1-single')).map((g) => g.place),
    ['1', '2', '3', '4', '5', '6'],
  );
  history.undo(doc);
  assert.ok(Math.abs(placeCentre(rowGraves(rowById(doc, 'l-II-1-second')), 7).x - 105) < 1e-6);
});

test('a place-from below 1 falls back to 1', () => {
  const doc = docWith([
    `<polygon id="l-II-4-single" data-kind="line" data-section="II" data-line="4" data-side="single" data-start="3" data-end="1" data-place-from="0" data-grave-count="2" points="0,40 60,40 60,50 0,50"/>`,
  ]);
  assert.deepEqual(
    getGraveLayout(rowById(doc, 'l-II-4-single'), 2).graves.map((g) => g.place),
    ['1', '2'],
  );
});

// Item 7: estimatePlace, pairRows and index on the two pieces.
test('estimatePlace puts place 7 at the start of the second piece', () => {
  const doc = docWith([FIRST, SECOND]);
  const idx = index(doc);
  const pieces = pairRows(idx.lines, 'II', 1);
  assert.ok(pieces.pieces, 'two single rows give pieces');
  assert.equal(pieces.pieces.length, 2);
  const found = estimatePlace(pieces, 7);
  assert.equal(found.reason, null);
  assert.equal(found.kind, 'estimated');
  // The start of the second piece is the middle of its start edge, x = 100.
  assert.ok(Math.abs(found.point.x - 100) < 1e-9, `x ${found.point.x}`);
  assert.ok(Math.abs(found.point.y - 5) < 1e-9, `y ${found.point.y}`);
  const second = getPoints(rowById(doc, 'l-II-1-second'));
  assert.ok(found.point.x >= 100 && found.point.x <= 140);
  assert.ok(pointInPolygon({ x: 120, y: 5 }, second));
  assert.equal(
    pointInPolygon({ x: found.point.x + 1e-9, y: 5 }, getPoints(rowById(doc, 'l-II-1-single'))),
    false,
  );
});

test('estimatePlace: place 11 is out of range of the pieces', () => {
  const doc = docWith([FIRST, SECOND]);
  const pieces = pairRows(index(doc).lines, 'II', 1);
  assert.equal(estimatePlace(pieces, 11).reason, 'out_of_range');
  assert.equal(estimatePlace(pieces, 11).point, null);
});

test('estimatePlace: place 3 is in the first piece, place 6 at its far end', () => {
  const doc = docWith([FIRST, SECOND]);
  const pieces = pairRows(index(doc).lines, 'II', 1);
  const three = estimatePlace(pieces, 3);
  assert.ok(three.point.x > 0 && three.point.x < 60);
  const six = estimatePlace(pieces, 6);
  assert.ok(Math.abs(six.point.x - 60) < 1e-9);
});

test('estimatePlace on a single piece: below its first place is out of range', () => {
  const doc = docWith([FIRST, SECOND]);
  const second = index(doc).lines.find((r) => r.id === 'l-II-1-second');
  assert.equal(estimatePlace(second, 6).reason, 'out_of_range');
  assert.ok(Math.abs(estimatePlace(second, 7).point.x - 100) < 1e-9);
  assert.ok(Math.abs(estimatePlace(second, 10).point.x - 140) < 1e-9);
  assert.equal(estimatePlace(second, 11).reason, 'out_of_range');
});

test('pieces with no count at all give no_count', () => {
  const doc = docWith([
    `<polygon id="l-II-5-single" data-kind="line" data-section="II" data-line="5" data-side="single" data-start="3" data-end="1" points="0,60 60,60 60,70 0,70"/>`,
    `<polygon id="l-II-5-b" data-kind="line" data-section="II" data-line="5" data-side="single" data-start="3" data-end="1" points="100,60 140,60 140,70 100,70"/>`,
  ]);
  const pieces = pairRows(index(doc).lines, 'II', 5);
  assert.equal(estimatePlace(pieces, 1).reason, 'no_count');
});

test('a single row keeps its own place range for estimatePlace', () => {
  const doc = docWith([FIRST]);
  const single = index(doc).lines[0];
  assert.ok(Math.abs(estimatePlace(single, 1).point.x) < 1e-9);
  assert.ok(Math.abs(estimatePlace(single, 6).point.x - 60) < 1e-9);
  assert.equal(estimatePlace(single, 7).reason, 'out_of_range');
});

test('rowTicks run from the first place of the row: 7..10 on the second piece', () => {
  const doc = docWith([FIRST, SECOND]);
  const ticks = rowTicks(rowById(doc, 'l-II-1-second'));
  assert.deepEqual(
    ticks.map((t) => t.place),
    [7, 8, 9, 10],
  );
  assert.ok(Math.abs(ticks[0].x - 100) < 1e-9);
  assert.ok(Math.abs(ticks[3].x - 140) < 1e-9);
  assert.deepEqual(
    rowTicks(rowById(doc, 'l-II-1-single')).map((t) => t.place),
    [1, 2, 3, 4, 5, 6],
  );
});

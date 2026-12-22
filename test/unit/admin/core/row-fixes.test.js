import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../../../src/shared/svg/index.js';
import { createHistory } from '../../../../src/web/admin/core/commands.js';
import { getPoints, resolve } from '../../../../src/web/admin/core/editOps.js';
import {
  flipRowCommand,
  rotateRowEdgesCommand,
  setGraveStartEdgeCommand,
} from '../../../../src/web/admin/core/lineOps.js';
import { fourSides, isUsableRowEnds } from '../../../../src/shared/svg/rowEnds.js';

const ID = 'l-1-1-single';

// A six-point row (T28's points) already repaired to 2/0, with three graves of widths 1,2,3.
function docWithRow(attrs = {}) {
  const data = {
    'data-start': '2',
    'data-end': '0',
    'data-ends': 'shape',
    'data-grave-count': '3',
    'data-grave-widths': '1,2,3',
    ...attrs,
  };
  const extra = Object.entries(data)
    .map(([k, v]) => `${k}="${v}"`)
    .join(' ');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="sections" data-visible-default="true" data-sort="1"/>
  <g data-layer="lines" data-visible-default="true" data-sort="2">
    <polygon id="${ID}" data-kind="line" data-section="1" data-line="1" data-side="single" ${extra} points="10,3 10,6 0,6 0,3 0,0 10,0"/>
  </g>
  <g data-layer="graves" data-visible-default="false" data-sort="3"/>
  <g data-layer="buildings" data-visible-default="true" data-sort="4"/>
  <g data-layer="statues" data-visible-default="true" data-sort="5"/>
  <g data-layer="paths" data-visible-default="true" data-sort="6"/>
</svg>`;
  return { doc: parse(svg), history: createHistory() };
}

const ends = (row) => [row.getAttribute('data-start'), row.getAttribute('data-end')];

test('flip turns the widths round for the grave count (item 6)', () => {
  const { doc, history } = docWithRow({ 'data-grave-count': '2' });
  const row = resolve(doc, ID);
  history.execute(flipRowCommand(doc, ID), doc);
  assert.deepEqual(ends(row), ['0', '2']);
  assert.equal(row.getAttribute('data-grave-widths'), '2,1');
  history.undo(doc);
  assert.deepEqual(ends(row), ['2', '0']);
  assert.equal(row.getAttribute('data-grave-widths'), '1,2,3');
});

test('flip with widths 1,2,3 gives 3,2,1 and undo restores both (T23)', () => {
  const { doc, history } = docWithRow();
  const row = resolve(doc, ID);
  history.execute(flipRowCommand(doc, ID), doc);
  assert.equal(row.getAttribute('data-grave-widths'), '3,2,1');
  history.undo(doc);
  assert.equal(row.getAttribute('data-grave-widths'), '1,2,3');
  assert.deepEqual(ends(row), ['2', '0']);
});

test('flip with no stored widths changes no widths', () => {
  const { doc, history } = docWithRow();
  const row = resolve(doc, ID);
  row.removeAttribute('data-grave-widths');
  history.execute(flipRowCommand(doc, ID), doc);
  assert.equal(row.getAttribute('data-grave-widths'), null);
  assert.deepEqual(ends(row), ['0', '2']);
});

test('the number button on the other half of the opposite end reverses the widths (item 5)', () => {
  const { doc, history } = docWithRow();
  const row = resolve(doc, ID);
  // Edge 5 is on the same side as the old end (edge 0), but is not edge 0.
  history.execute(setGraveStartEdgeCommand(doc, ID, 5), doc);
  assert.deepEqual(ends(row), ['5', '2']);
  assert.equal(row.getAttribute('data-grave-widths'), '3,2,1');
});

test('the number button on the start side keeps the widths', () => {
  const { doc, history } = docWithRow();
  const row = resolve(doc, ID);
  // Edge 3 is on the start side (edge 2's side), so the numbering does not turn round.
  history.execute(setGraveStartEdgeCommand(doc, ID, 3), doc);
  assert.equal(row.getAttribute('data-grave-widths'), '1,2,3');
});

test('four presses of rotate give four usable pairs, one per side, and return to the first', () => {
  const { doc, history } = docWithRow();
  const row = resolve(doc, ID);
  const points = getPoints(row);
  const sides = fourSides(points).side;
  const seen = [];
  const first = ends(row);
  for (let press = 0; press < 4; press++) {
    history.execute(rotateRowEdgesCommand(doc, ID), doc);
    const [start, end] = ends(row).map(Number);
    assert.ok(isUsableRowEnds(points, start, end), `press ${press + 1} gives a usable pair`);
    seen.push(sides[start]);
  }
  assert.equal(new Set(seen).size, 4, 'one pair per side');
  assert.deepEqual(ends(row), first);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize } from '../../src/shared/svg/index.js';
import { walkElements } from '../../src/shared/svg/xml.js';
import { createHistory } from '../../src/web/admin/core/commands.js';
import { createRowCommand, splitRowIntoRowsCommand } from '../../src/web/admin/core/lineOps.js';
import {
  mergeOthersIntoDocument,
  moveOwnNewNumbers,
  otherAddedIds,
} from '../../src/web/admin/editor/collaborationSync.js';

const SECTIONS = `<g data-layer="sections" data-visible-default="true" data-sort="1">
  <polygon id="s-A" data-kind="section" data-section="A" points="0,0 300,0 300,300 0,300"/>
  <polygon id="s-II" data-kind="section" data-section="II" points="400,0 700,0 700,300 400,300"/>
</g>`;
const row = (id, section, line, { label = null, points = '10,10 110,10 110,20 10,20' } = {}) =>
  `<polygon id="${id}" data-kind="line" data-section="${section}" data-line="${line}"${
    label === null ? '' : ` data-line-label="${label}"`
  } data-side="single" data-start="0" data-end="2" data-grave-count="3" points="${points}"/>`;
const grave = (id, section, line, x, y) =>
  `<circle id="${id}" data-kind="grave" data-section="${section}" data-line="${line}" data-grave="1" cx="${x}" cy="${y}" r="1"/>`;
const map = ({ rows = [], graves = [], roads = [], pathways = [] } = {}) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
  ${SECTIONS}
  <g data-layer="lines" data-visible-default="true" data-sort="2">${rows.join('')}</g>
  <g data-layer="graves" data-visible-default="false" data-sort="3">${graves.join('')}</g>
  <g data-layer="roads" data-visible-default="true" data-sort="4">${roads.join('')}</g>
  <g data-layer="pathways" data-visible-default="true" data-sort="5">${pathways.join('')}</g>
</svg>`;
const road = (id, dataId) =>
  `<path id="${id}" data-kind="road" data-id="${dataId}" d="M0,0 L10,0"/>`;

const idsIn = (svg) =>
  [...walkElements(parse(svg).documentElement)].map((el) => el.getAttribute('id')).filter(Boolean);
const numberOf = (svg, id) =>
  [...walkElements(parse(svg).documentElement)]
    .find((el) => el.getAttribute('id') === id)
    ?.getAttribute('data-line');

/** Merges the other editor's rows into a document as the editor does, then moves own numbers. */
function mergeAndMove(localSvg, ackSvg, remoteSvg) {
  const doc = parse(localSvg);
  const ownBase = new Set(idsIn(ackSvg));
  const ownNewIds = idsIn(localSvg).filter((id) => !ownBase.has(id));
  const merged = mergeOthersIntoDocument(doc, { acknowledgedSvg: ackSvg, remoteSvg });
  assert.deepEqual(merged.conflicts, []);
  const otherNewIds = idsIn(remoteSvg).filter((id) => !new Set(idsIn(ackSvg)).has(id));
  const moved = moveOwnNewNumbers(doc, { ownNewIds, otherNewIds });
  return { svg: serialize(doc), ...moved };
}

// U5: A has new rows 5, 6, 7 and B has 5, 6: A's become 7, 8, 9, in the same order.
test('U5 the later saver’s new rows move together to the next free numbers, in order', () => {
  const ack = map();
  const local = map({
    rows: [row('l-A-a5', 'A', 5), row('l-A-a6', 'A', 6), row('l-A-a7', 'A', 7)],
  });
  const remote = map({ rows: [row('l-A-b5', 'A', 5), row('l-A-b6', 'A', 6)] });
  const result = mergeAndMove(local, ack, remote);
  assert.equal(numberOf(result.svg, 'l-A-a5'), '7');
  assert.equal(numberOf(result.svg, 'l-A-a6'), '8');
  assert.equal(numberOf(result.svg, 'l-A-a7'), '9');
  assert.equal(numberOf(result.svg, 'l-A-b5'), '5');
  assert.equal(numberOf(result.svg, 'l-A-b6'), '6');
});

// U6: the label that was the number moves with it; other labels stay.
test('U6 a label equal to the number moves; a label such as 5b stays', () => {
  const ack = map();
  const local = map({
    rows: [row('l-A-x', 'A', 5, { label: '5' }), row('l-A-y', 'A', 5, { label: '5b' })],
  });
  const remote = map({ rows: [row('l-A-other', 'A', 5)] });
  const result = mergeAndMove(local, ack, remote);
  const label = (id) =>
    [...walkElements(parse(result.svg).documentElement)]
      .find((el) => el.getAttribute('id') === id)
      .getAttribute('data-line-label');
  assert.equal(numberOf(result.svg, 'l-A-x'), '6');
  assert.equal(label('l-A-x'), '6');
  assert.equal(numberOf(result.svg, 'l-A-y'), '6');
  assert.equal(label('l-A-y'), '5b');
});

// U7: rows in different sections with the same number: nothing changes.
test('U7 rows in different sections with the same number are not moved', () => {
  const ack = map();
  const local = map({ rows: [row('l-II-mine', 'II', 5)] });
  const remote = map({ rows: [row('l-A-other', 'A', 5)] });
  const result = mergeAndMove(local, ack, remote);
  assert.equal(numberOf(result.svg, 'l-II-mine'), '5');
  assert.deepEqual(result.changed, []);
});

// U8: this editor’s new grave points inside a moved row follow it; another row’s points do not.
test('U8 own grave points inside a moved row follow it, and other graves stay', () => {
  const ack = map({
    rows: [row('l-A-base', 'A', 9)],
    graves: [grave('g-A-base-1', 'A', 5, 50, 20)],
  });
  const local = map({
    rows: [
      row('l-A-base', 'A', 9),
      row('l-A-mine', 'A', 5, { points: '10,10 110,10 110,30 10,30' }),
    ],
    graves: [grave('g-A-mine-1', 'A', 5, 50, 20), grave('g-A-base-1', 'A', 5, 50, 20)],
  });
  const remote = map({
    rows: [
      row('l-A-base', 'A', 9),
      row('l-A-other', 'A', 5, { points: '200,200 210,200 210,210 200,210' }),
    ],
    graves: [grave('g-A-base-1', 'A', 5, 50, 20)],
  });
  // g-A-base-1 is not this editor's new grave point: it keeps its number.
  const result = mergeAndMove(local, ack, remote);
  const graveLine = (id) =>
    [...walkElements(parse(result.svg).documentElement)]
      .find((el) => el.getAttribute('id') === id)
      .getAttribute('data-line');
  assert.equal(numberOf(result.svg, 'l-A-mine'), '6');
  assert.equal(graveLine('g-A-mine-1'), '6');
  assert.equal(graveLine('g-A-base-1'), '5');
});

// U9: sections and features keep their names and both stay; roads and pathways get a new number.
test('U9 two sections of one name and two roads with one number all stay', () => {
  const ack = map();
  const local = map({ roads: [road('r-3-mine', 3)] });
  const remote = map({ roads: [road('r-3-other', 3)] });
  const result = mergeAndMove(local, ack, remote);
  const ids = idsIn(result.svg);
  assert.ok(ids.includes('r-3-mine') && ids.includes('r-3-other'), 'both roads stay');
  const dataIdOf = (id) =>
    [...walkElements(parse(result.svg).documentElement)]
      .find((el) => el.getAttribute('id') === id)
      .getAttribute('data-id');
  assert.equal(dataIdOf('r-3-mine'), '4');
  assert.equal(dataIdOf('r-3-other'), '3');
  assert.ok(
    result.changed.every((id) => id.startsWith('r-')),
    'only the own road changed',
  );
});

// U10: undo after the number moved removes only this editor’s own row; the other row stays.
test('U10 undo after the number moved removes only the own row', () => {
  const ack = map();
  const doc = parse(ack);
  const history = createHistory();
  const own = createRowCommand(doc, {
    section: 'A',
    line: 5,
    points: [
      { x: 10, y: 40 },
      { x: 110, y: 40 },
      { x: 110, y: 50 },
      { x: 10, y: 50 },
    ],
  });
  history.execute(own, doc);
  const ownedBeforeMerge = idsIn(serialize(doc));
  const remote = map({ rows: [row('l-A-other', 'A', 5)] });
  mergeOthersIntoDocument(doc, { acknowledgedSvg: ack, remoteSvg: remote });
  const moved = moveOwnNewNumbers(doc, {
    ownNewIds: ownedBeforeMerge.filter((id) => id !== 'l-A-other' && !idsIn(ack).includes(id)),
    otherNewIds: ['l-A-other'],
  });
  assert.deepEqual(moved.changed, [own.id]);
  assert.equal(numberOf(serialize(doc), own.id), '6');
  history.undo(doc);
  const after = serialize(doc);
  assert.equal(idsIn(after).includes(own.id), false, 'the own row is gone');
  assert.equal(numberOf(after, 'l-A-other'), '5', 'the other row stays on its number');
});

// U11: splitting a row keeps the ids of the rows it shifts, and the other editor’s edit to a
// shifted row merges without a conflict.
test('U11 an edit to a shifted row merges without a conflict when the id is kept', () => {
  const ack = map({ rows: [row('l-A-12', 'A', 12), row('l-A-13', 'A', 13)] });
  const doc = parse(ack);
  createHistory().execute(splitRowIntoRowsCommand(doc, 'l-A-12', 3), doc);
  assert.equal(numberOf(serialize(doc), 'l-A-13'), '15', 'the shifted row kept its id and moved');
  const remote = map({
    rows: [row('l-A-12', 'A', 12), row('l-A-13', 'A', 13, { points: '10,30 120,30 120,40 10,40' })],
  });
  const merged = mergeOthersIntoDocument(doc, { acknowledgedSvg: ack, remoteSvg: remote });
  assert.deepEqual(merged.conflicts, []);
  const shifted = [...walkElements(doc.documentElement)].find(
    (el) => el.getAttribute('id') === 'l-A-13',
  );
  assert.equal(shifted.getAttribute('points'), '10,30 120,30 120,40 10,40');
  assert.equal(shifted.getAttribute('data-line'), '15');
});

const pointsOf = (svg, id) =>
  [...walkElements(parse(svg).documentElement)]
    .find((el) => el.getAttribute('id') === id)
    ?.getAttribute('points');

test('U14 two changes to a row’s headstone edge and its ends clash; a number change still merges', () => {
  const ack = map({ rows: [row('l-A-12', 'A', 12)] });
  // This editor inserts a corner (points); another editor changes the row's ends.
  const doc = parse(ack);
  const shape = [...walkElements(doc.documentElement)].find(
    (el) => el.getAttribute('id') === 'l-A-12',
  );
  shape.setAttribute('points', '10,10 60,10 110,10 110,20 10,20');
  const remoteEnds = ack.replace('data-start="0" data-end="2"', 'data-start="4" data-end="1"');
  const clashed = mergeOthersIntoDocument(doc, { acknowledgedSvg: ack, remoteSvg: remoteEnds });
  assert.deepEqual(clashed.conflicts, ['l-A-12']);

  // The other editor only renumbers its row: that merges with the local geometry change.
  const doc2 = parse(ack);
  const shape2 = [...walkElements(doc2.documentElement)].find(
    (el) => el.getAttribute('id') === 'l-A-12',
  );
  shape2.setAttribute('points', '10,10 60,10 110,10 110,20 10,20');
  const renumbered = ack.replace('data-line="12"', 'data-line="13"');
  const merged = mergeOthersIntoDocument(doc2, { acknowledgedSvg: ack, remoteSvg: renumbered });
  assert.deepEqual(merged.conflicts, []);
  assert.equal(pointsOf(serialize(doc2), 'l-A-12'), '10,10 60,10 110,10 110,20 10,20');
});

test('U15 a row this editor added, whose save answer was lost, is not another editor’s row', () => {
  // The acknowledged base predates this editor's own row; the server already holds that row.
  const ack = map({ rows: [row('l-A-5', 'A', 5)] });
  const remote = map({
    rows: [row('l-A-5', 'A', 5), row('l-A-6-single-own', 'A', 5), row('l-A-7', 'A', 7)],
  });
  assert.deepEqual(otherAddedIds(ack, remote, ['l-A-6-single-own']), ['l-A-7']);
  assert.deepEqual(otherAddedIds(ack, remote, []), ['l-A-6-single-own', 'l-A-7']);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../src/shared/svg/index.js';
import { walkElements } from '../../src/shared/svg/xml.js';
import {
  mergeOthersIntoDocument,
  mergeRemoteMap,
} from '../../src/web/admin/editor/collaborationSync.js';
import { createHistory } from '../../src/web/admin/core/commands.js';
import { removeElementCommand } from '../../src/web/admin/core/editOps.js';
import { createRowCommand, splitRowCommand } from '../../src/web/admin/core/lineOps.js';

const RECT = '10,10 110,10 110,20 10,20';
const row = (n, points = RECT) =>
  `<polygon id="l-A-${n}-single" data-kind="line" data-section="A" data-line="${n}" data-side="single" data-start="0" data-end="2" data-grave-count="3" points="${points}"/>`;
const map = (rows, extra = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">` +
  `<g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 500,0 500,500 0,500"/></g>` +
  `<g data-layer="lines" data-visible-default="true" data-sort="2">${rows.join('')}</g>${extra}` +
  `<g data-layer="graves" data-visible-default="false" data-sort="3"/></svg>`;

const ids = (doc) =>
  [...walkElements(doc.documentElement)].map((e) => e.getAttribute('id')).filter(Boolean);

// Another editor adds row 3 and the document keeps its own undo steps.
test('undo of a delete after a merge brings the deleted row back and keeps the other row', () => {
  const ack = map([row(1), row(2)]);
  const doc = parse(ack);
  const history = createHistory();
  history.execute(removeElementCommand(doc, 'l-A-1-single'), doc);
  const remote = map([row(1), row(2), row(3, '200,10 300,10 300,20 200,20')]);
  const result = mergeOthersIntoDocument(doc, { acknowledgedSvg: ack, remoteSvg: remote });
  assert.deepEqual(result.conflicts, []);
  assert.ok(ids(doc).includes('l-A-3-single'));
  history.undo(doc);
  assert.ok(ids(doc).includes('l-A-1-single'), 'own delete is undone');
  assert.ok(ids(doc).includes('l-A-3-single'), 'other editor\u2019s row stays');
});

test('undo of a delete when the other editor removed the next row still restores the row', () => {
  const ack = map([row(1), row(2)]);
  const doc = parse(ack);
  const history = createHistory();
  history.execute(removeElementCommand(doc, 'l-A-1-single'), doc);
  const remote = map([row(1)]);
  mergeOthersIntoDocument(doc, { acknowledgedSvg: ack, remoteSvg: remote });
  assert.ok(!ids(doc).includes('l-A-2-single'));
  history.undo(doc);
  assert.ok(ids(doc).includes('l-A-1-single'), 'own delete is undone');
  assert.ok(!ids(doc).includes('l-A-2-single'));
});

test('undo of a create after a merge removes only the created row', () => {
  const ack = map([row(2, '200,10 300,10 300,20 200,20')]);
  const doc = parse(ack);
  const history = createHistory();
  history.execute(
    createRowCommand(doc, {
      section: 'A',
      line: 1,
      points: [
        { x: 10, y: 30 },
        { x: 110, y: 30 },
        { x: 110, y: 40 },
        { x: 10, y: 40 },
      ],
    }),
    doc,
  );
  const remote = map([
    row(2, '200,10 300,10 300,20 200,20'),
    row(3, '400,10 450,10 450,20 400,20'),
  ]);
  mergeOthersIntoDocument(doc, { acknowledgedSvg: ack, remoteSvg: remote });
  history.undo(doc);
  assert.ok(!ids(doc).includes('l-A-1-single'), 'own create is undone');
  assert.ok(ids(doc).includes('l-A-2-single'));
  assert.ok(ids(doc).includes('l-A-3-single'), 'other editor\u2019s row stays');
});

test('undo of a split after a merge restores the row and keeps the other editor\u2019s row', () => {
  const ack = map([row(1)]);
  const doc = parse(ack);
  const history = createHistory();
  history.execute(splitRowCommand(doc, 'l-A-1-single'), doc);
  const before = ids(doc).filter((id) => id.startsWith('l-A-'));
  assert.ok(before.length > 1, 'the split made more than one row');
  const remote = map([row(1), row(3, '400,10 450,10 450,20 400,20')]);
  mergeOthersIntoDocument(doc, { acknowledgedSvg: ack, remoteSvg: remote });
  history.undo(doc);
  const after = ids(doc).filter((id) => id.startsWith('l-A-'));
  assert.ok(after.includes('l-A-1-single'), 'the original row is back');
  assert.ok(after.includes('l-A-3-single'), 'other editor\u2019s row stays');
  assert.equal(after.length, 2);
});

// A layer this document does not have yet is created, rather than the element going into the first group.
test('a remote element in a layer this document lacks lands in that layer', () => {
  const ack = map([row(1)]);
  const remote = map(
    [row(1)],
    '<g data-layer="buildings" data-visible-default="true" data-sort="4"><polygon id="b-1" data-kind="building" points="0,0 5,0 5,5"/></g>',
  );
  const result = mergeRemoteMap({ acknowledgedSvg: ack, localSvg: ack, remoteSvg: remote });
  const doc = parse(result.svg);
  const building = [...walkElements(doc.documentElement)].find(
    (e) => e.getAttribute('id') === 'b-1',
  );
  assert.ok(building, 'building is in the document');
  assert.equal(building.parentNode.getAttribute('data-layer'), 'buildings');
});

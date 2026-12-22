import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize, validate } from '../../../src/shared/svg/index.js';
import { repairDocument } from '../../../src/shared/svg/repair.js';

const wrap = (inner) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="roads" data-name="Roads">${inner}</g>
  <g data-layer="lines" data-name="Lines">
    <polygon id="l-1-1-single" data-kind="line" data-section="1" data-line="1" data-side="single" data-start="0" data-end="2" points="0,0 10,0 10,10 0,10"/>
  </g>
</svg>`;

test('duplicate ids: first keeps the id, later shape gets a new one, both survive', () => {
  const doc = parse(
    wrap(
      '<path id="r-1" data-kind="road" data-id="1" d="M0 0 L10 10"/><path id="r-1" data-kind="road" data-id="2" d="M5 5 L20 20"/>',
    ),
  );
  const { changes } = repairDocument(doc);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].rule, 3);
  const ids = [...doc.getElementsByTagName('path')].map((p) => [
    p.getAttribute('id'),
    p.getAttribute('data-id'),
  ]);
  assert.deepEqual(ids, [
    ['r-1', '1'],
    ['r-1-2', '2'],
  ]);
  const errors = validate(doc).errors.filter((e) => e.rule === 3);
  assert.equal(errors.length, 0);
});

test('row edge indices out of range are reset to valid, distinct edges', () => {
  const doc = parse(
    wrap('')
      .replace('data-end="2"', 'data-end="7"')
      .replace('points="0,0 10,0 10,10 0,10"', 'points="0,0 10,0 10,10"'),
  );
  repairDocument(doc);
  const row = doc.getElementsByTagName('polygon')[0];
  const start = Number(row.getAttribute('data-start'));
  const end = Number(row.getAttribute('data-end'));
  assert.ok(start < 3 && end < 3 && start !== end);
  assert.equal(validate(doc).errors.filter((e) => e.rule === 5).length, 0);
});

test('a clean document is left untouched', () => {
  const doc = parse(wrap('<path id="r-1" data-kind="road" data-id="1" d="M0 0 L10 10"/>'));
  const before = serialize(doc);
  assert.deepEqual(repairDocument(doc).changes, []);
  assert.equal(serialize(doc), before);
});

test('a row without stored ends gets the ends its shape implies, and keeps them', () => {
  const rowDoc = (w, h) =>
    parse(
      wrap('')
        .replace('data-start="0" data-end="2" ', '')
        .replace('points="0,0 10,0 10,10 0,10"', `points="0,0 ${w},0 ${w},${h} 0,${h}"`),
    );
  // Wide rectangle: the vertical edges 1 and 3 are the short ends.
  const wide = rowDoc(100, 40);
  repairDocument(wide);
  const wideRow = wide.getElementsByTagName('polygon')[0];
  assert.equal(wideRow.getAttribute('data-start'), '1');
  assert.equal(wideRow.getAttribute('data-end'), '3');
  // Tall rectangle: the horizontal edges 0 and 2 are the short ends.
  const tall = rowDoc(40, 100);
  repairDocument(tall);
  const tallRow = tall.getElementsByTagName('polygon')[0];
  assert.equal(tallRow.getAttribute('data-start'), '0');
  assert.equal(tallRow.getAttribute('data-end'), '2');
});

test('a stored row end pair is kept when the row is stretched through square', () => {
  const doc = parse(
    wrap('')
      .replace('data-start="0" data-end="2" ', '')
      .replace('points="0,0 10,0 10,10 0,10"', 'points="0,0 100,0 100,95 0,95"'),
  );
  repairDocument(doc);
  const row = doc.getElementsByTagName('polygon')[0];
  const stored = [row.getAttribute('data-start'), row.getAttribute('data-end')];
  // Stretch it: the stored ends must not change with the shape.
  row.setAttribute('points', '0,0 100,0 100,105 0,105');
  repairDocument(doc);
  assert.deepEqual([row.getAttribute('data-start'), row.getAttribute('data-end')], stored);
});

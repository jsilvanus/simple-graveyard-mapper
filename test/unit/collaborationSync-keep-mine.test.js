import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize } from '../../src/shared/svg/index.js';
import { walkElements } from '../../src/shared/svg/xml.js';
import {
  keepMineMerge,
  mergeOthersIntoDocument,
} from '../../src/web/admin/editor/collaborationSync.js';

const BG = `<g data-layer="background" data-visible-default="true" data-sort="0"><g id="bg" data-tileset="tiles.sigma" data-dx="0" data-dy="0" data-scale="1" data-opacity="1" data-name="Map"/></g>`;
const SECTION = `<g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>`;
const row = (n, points = '10,10 40,10 40,20 10,20') =>
  `<polygon id="l-A-${n}" data-kind="line" data-section="A" data-line="${n}" data-side="single" data-start="0" data-end="2" data-grave-count="3" points="${points}"/>`;
const map = (rows) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">${BG}${SECTION}<g data-layer="lines" data-visible-default="true" data-sort="2">${rows.join('')}</g><g data-layer="graves" data-visible-default="false" data-sort="3"/></svg>`;

const elementIn = (svg, id) =>
  [...walkElements(parse(svg).documentElement)].find((e) => e.getAttribute('id') === id) ?? null;
const idsIn = (svg) =>
  [...walkElements(parse(svg).documentElement)].map((e) => e.getAttribute('id')).filter(Boolean);

// The same change on both sides (for example, a save that was sent twice) is not a conflict.
test('K1 a change both editors made the same way merges without a conflict', () => {
  const acknowledged = map([row(1)]);
  const local = map([row(1, '10,10 50,10 50,20 10,20')]);
  const remote = map([row(1, '10,10 50,10 50,20 10,20'), row(9, '70,10 95,10 95,20 70,20')]);
  const result = mergeOthersIntoDocument(parse(local), {
    acknowledgedSvg: acknowledged,
    remoteSvg: remote,
  });
  assert.deepEqual(result.conflicts, []);
});

// A and B both change row 1; B also adds row 9. Keep mine: row 1 is A's, row 9 stays.
test('K2 keep mine keeps this editor’s conflicting row and the other editor’s rows', () => {
  const base = map([row(1)]);
  const local = map([row(1, '10,10 45,10 45,20 10,20')]);
  const server = map([row(1, '10,10 60,10 60,20 10,20'), row(9, '70,10 95,10 95,20 70,20')]);
  const result = keepMineMerge({ baseSvg: base, localSvg: local, serverSvg: server });
  assert.deepEqual(result.conflicts, []);
  assert.equal(elementIn(result.svg, 'l-A-1').getAttribute('points'), '10,10 45,10 45,20 10,20');
  assert.ok(elementIn(result.svg, 'l-A-9'), 'the other editor’s row 9 stays');
});

// A's own new row (not changed by B) is kept, and B's change to another row stays too.
test('K3 keep mine keeps this editor’s other new row and the other editor’s other change', () => {
  const base = map([row(1), row(2)]);
  const local = map([row(1, '10,10 45,10 45,20 10,20'), row(2), row(3, '60,10 80,10 80,20 60,20')]);
  const server = map([row(1, '10,10 60,10 60,20 10,20'), row(2, '20,30 40,30 40,40 20,40')]);
  const result = keepMineMerge({ baseSvg: base, localSvg: local, serverSvg: server });
  assert.deepEqual(result.conflicts, []);
  assert.equal(elementIn(result.svg, 'l-A-1').getAttribute('points'), '10,10 45,10 45,20 10,20');
  assert.equal(elementIn(result.svg, 'l-A-2').getAttribute('points'), '20,30 40,30 40,40 20,40');
  assert.ok(idsIn(result.svg).includes('l-A-3'), 'this editor’s new row stays');
});

// A removed row 1 while B changed it: keep mine means the row is gone, the rest stays.
test('K4 keep mine on a removal keeps the removal and the other rows', () => {
  const base = map([row(1), row(2)]);
  const local = map([row(2)]);
  const server = map([row(1, '10,10 60,10 60,20 10,20'), row(2), row(9)]);
  const result = keepMineMerge({ baseSvg: base, localSvg: local, serverSvg: server });
  assert.deepEqual(result.conflicts, []);
  assert.equal(elementIn(result.svg, 'l-A-1'), null);
  assert.ok(elementIn(result.svg, 'l-A-9'));
});

// Serialize round trip: the result is a valid map text.
test('K5 keep mine returns map text', () => {
  const base = map([row(1)]);
  const result = keepMineMerge({ baseSvg: base, localSvg: base, serverSvg: base });
  assert.equal(result.svg, serialize(parse(result.svg)));
});

// Numbers that differ only in rounding (local full precision, server rounded) are the same element.
test('K6 the same change with numbers rounded differently is not a conflict', () => {
  const acknowledged = map([row(1)]);
  const local = map([row(1, '10.123456789,10 50,10 50,20 10,20')]);
  const remote = map([row(1, '10.12346,10 50,10 50,20 10,20'), row(9, '70,10 95,10 95,20 70,20')]);
  const result = mergeOthersIntoDocument(parse(local), {
    acknowledgedSvg: acknowledged,
    remoteSvg: remote,
  });
  assert.deepEqual(result.conflicts, []);
});

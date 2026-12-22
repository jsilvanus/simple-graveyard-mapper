import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeRange, placeFromOf } from '../../../src/shared/svg/placeRange.js';
import { index, parse } from '../../../src/shared/svg/index.js';

function el(attrs) {
  const body = Object.entries(attrs)
    .map(([name, value]) => `${name}="${value}"`)
    .join(' ');
  const doc = parse(
    `<svg xmlns="http://www.w3.org/2000/svg"><g data-layer="lines" data-sort="2"><polygon id="l-A-1" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="0" data-end="2" ${body} points="0,0 10,0 10,5 0,5"/></g></svg>`,
  );
  return doc.documentElement.getElementsByTagName('polygon')[0];
}

test('placeRange: from defaults to 1 and count gives the range', () => {
  assert.deepEqual(placeRange(el({ 'data-grave-count': '6' })), { from: 1, to: 6 });
  assert.equal(placeFromOf(el({ 'data-grave-count': '6' })), 1);
});

test('placeRange: data-place-from starts the range', () => {
  assert.deepEqual(placeRange(el({ 'data-place-from': '7', 'data-grave-count': '4' })), {
    from: 7,
    to: 10,
  });
});

test('placeRange: a count wins over a stale data-place-to', () => {
  assert.deepEqual(
    placeRange(el({ 'data-place-from': '7', 'data-place-to': '99', 'data-grave-count': '4' })),
    { from: 7, to: 10 },
  );
});

test('placeRange: no count but valid ends gives to - from + 1', () => {
  assert.deepEqual(placeRange(el({ 'data-place-from': '7', 'data-place-to': '10' })), {
    from: 7,
    to: 10,
  });
});

test('placeRange: no count and no usable ends gives null', () => {
  assert.equal(placeRange(el({})), null);
  assert.equal(placeRange(el({ 'data-grave-count': '0' })), null);
  assert.equal(placeRange(el({ 'data-place-from': '5', 'data-place-to': '2' })), null);
});

test('placeRange: unusable place-from falls back to 1, never to Number(null)', () => {
  assert.deepEqual(placeRange(el({ 'data-place-from': '0', 'data-grave-count': '3' })), {
    from: 1,
    to: 3,
  });
  assert.deepEqual(placeRange(el({ 'data-place-from': 'x', 'data-grave-count': '3' })), {
    from: 1,
    to: 3,
  });
});

test('placeRange works on an index() line row', () => {
  const doc = parse(
    `<svg xmlns="http://www.w3.org/2000/svg"><g data-layer="lines" data-sort="2"><polygon id="l-A-1-single" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="0" data-end="2" data-place-from="7" data-grave-count="4" points="0,0 10,0 10,5 0,5"/></g></svg>`,
  );
  const [row] = index(doc).lines;
  assert.deepEqual(placeRange(row), { from: 7, to: 10 });
});

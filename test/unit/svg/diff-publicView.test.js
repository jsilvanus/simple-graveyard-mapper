import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diff, parse, publicView, serialize } from '../../../src/shared/svg/index.js';
import { fixture } from './helpers.js';

const base = () => parse(fixture('valid-map.svg'));

test('diff detects added, removed and changed elements by id', () => {
  const a = base();
  const text = serialize(a)
    .replace('id="f-church"', 'id="f-chapel"')
    .replace('data-grave-count="5"', 'data-grave-count="9"')
    .replace('</svg>', '  <circle id="new-1" cx="1" cy="1" r="1"/>\n</svg>');
  const result = diff(a, parse(text));

  assert.deepEqual(
    result.removed.map((r) => r.id),
    ['f-church'],
  );
  assert.deepEqual(
    result.added.map((r) => r.id),
    ['f-chapel', 'new-1'],
  );
  assert.deepEqual(
    result.changed.map((c) => c.id),
    ['l-A-1-a'],
  );
  assert.deepEqual(result.changed[0].attrs, { 'data-grave-count': { from: '5', to: '9' } });
});

test('diff ignores identical documents and numbers that only differ in rounding', () => {
  const a = base();
  // The fixture's cx 12.345 is stored as 12.35; 12.349 also rounds to 12.35, so it is not a change.
  const b = parse(serialize(a).replace(/cx="[^"]+"/, 'cx="12.349"'));
  assert.deepEqual(diff(a, b), { added: [], removed: [], changed: [] });
});

test('diff reports attribute removal as a change to null', () => {
  const a = base();
  const b = parse(serialize(a).replace(' data-grave-count="5"', ''));
  const change = diff(a, b).changed.find((c) => c.id === 'l-A-1-a');
  assert.deepEqual(change.attrs['data-grave-count'], { from: '5', to: null });
});

test('publicView never contains data-grave, and drops the graves layer', () => {
  const input = base();
  input.getElementById('s-A').setAttribute('data-note', 'Internal mapping note');
  const pub = serialize(publicView(input, { includeBackground: true }));
  // data-grave-count stays public (it only says how many graves a line has); data-grave= and data-slot= do not.
  assert.doesNotMatch(pub, / data-grave="/);
  assert.doesNotMatch(pub, /data-slot/);
  assert.doesNotMatch(pub, /data-layer="graves"/);
  assert.doesNotMatch(pub, /data-kind="grave"/);
  assert.doesNotMatch(pub, /data-note/);
});

test('publicView keeps only the requested layers', () => {
  const pub = publicView(base(), { layers: ['sections'] });
  const layers = Array.from(pub.documentElement.childNodes)
    .filter((n) => n.nodeType === 1 && n.getAttribute('data-layer'))
    .map((n) => n.getAttribute('data-layer'));
  assert.deepEqual(layers, ['sections']);
});

test('publicView drops background unless asked for it', () => {
  const without = serialize(publicView(base()));
  assert.doesNotMatch(without, /data-layer="background"/);
  const withBg = serialize(publicView(base(), { includeBackground: true }));
  assert.match(withBg, /data-layer="background"/);
});

test('publicView does not change the input document', () => {
  const input = base();
  const before = serialize(input);
  publicView(input);
  assert.equal(serialize(input), before);
});

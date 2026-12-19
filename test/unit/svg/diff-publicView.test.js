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

test('publicView materializes curved road surfaces from the canonical centerline', () => {
  const input = parse(`<svg xmlns="http://www.w3.org/2000/svg" data-sigma-schema="1">
    <g id="roads" data-layer="roads">
      <path id="r-1" data-kind="road" d="M0,0L10,0"
        data-road-profile='[{"x":0,"y":0,"left":2,"right":2},{"x":10,"y":0,"left":2,"right":2}]'
        data-road-edge-curves='{"left":[{"c1":{"x":3,"y":4},"c2":{"x":7,"y":4}}],"right":[null]}'/>
    </g>
  </svg>`);
  const pub = publicView(input);
  const surfaces = pub.getElementsByTagName('path');
  assert.equal(surfaces.length, 2);
  const surface = [...surfaces].find(
    (path) => path.getAttribute('data-derived-role') === 'surface',
  );
  assert.equal(surface.getAttribute('d'), 'M0,2C3,4 7,4 10,2L10,-2L0,-2Z');
  assert.equal(input.getElementsByTagName('path').length, 1);
});

test('publicView preserves legacy quadratic road centerline curvature', () => {
  const input = parse(`<svg xmlns="http://www.w3.org/2000/svg" data-sigma-schema="1">
    <g id="roads" data-layer="roads">
      <path id="r-legacy" data-kind="road" d="M0,0Q5,10 10,0"
        data-curve-handles='[{"x":5,"y":10}]'
        data-road-profile='[{"x":0,"y":0,"left":2,"right":2},{"x":10,"y":0,"left":2,"right":2}]'/>
    </g>
  </svg>`);
  const pub = publicView(input);
  const surface = [...pub.getElementsByTagName('path')].find(
    (path) => path.getAttribute('data-derived-role') === 'surface',
  );
  assert.match(surface.getAttribute('d'), /C/);
  assert.match(surface.getAttribute('d'), /10,-2/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize } from '../../../src/shared/svg/index.js';
import { parseTransform, transformPathData } from '../../../src/shared/svg/transform.js';
import { repairDocument } from '../../../src/shared/svg/repair.js';

const doc = (inner) =>
  parse(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="lines" data-name="Lines">${inner}</g>
</svg>`);

test('parseTransform multiplies a list of functions in order', () => {
  assert.deepEqual(parseTransform('translate(10 5)'), [1, 0, 0, 1, 10, 5]);
  assert.deepEqual(parseTransform('translate(10) scale(2)'), [2, 0, 0, 2, 10, 0]);
  assert.equal(parseTransform('skewX(10)'), null);
});

test('group translate moves polygon points and drops the attribute', () => {
  const d = doc(
    '<g transform="translate(10 5)"><polygon id="a" data-kind="line" points="0,0 10,0 10,10"/></g>',
  );
  const { changes } = repairDocument(d);
  assert.ok(changes.some((c) => c.rule === 1 && /moved/.test(c.message)));
  assert.equal(d.getElementsByTagName('g')[1].getAttribute('transform'), null);
  assert.equal(d.getElementsByTagName('polygon')[0].getAttribute('points'), '10,5 20,5 20,15');
});

test('group scale moves curve control points and path absolute and relative commands', () => {
  const d = doc(
    '<g transform="matrix(2 0 0 2 0 0)"><path id="p" data-kind="road" d="M1 1 l2 0 L5 5 Z" data-road-profile="[{&quot;x&quot;:1,&quot;y&quot;:1,&quot;left&quot;:2}]"/></g>',
  );
  repairDocument(d);
  const p = d.getElementsByTagName('path')[0];
  assert.equal(p.getAttribute('d'), 'M 2 2 L 6 2 L 10 10 Z');
  assert.deepEqual(JSON.parse(p.getAttribute('data-road-profile')), [{ x: 2, y: 2, left: 2 }]);
});

test('transformPathData keeps smooth curves smooth after a transform', () => {
  // The S command reflects the previous second control point (10,10) about
  // the end point (10,0), giving (10,-10). After translate(5,0) that is (15,-10).
  const out = transformPathData('M0 0 C 0 10 10 10 10 0 S 20 -10 20 0', [1, 0, 0, 1, 5, 0]);
  assert.match(out, /^M 5 0 C 5 10 15 10 15 0 C 15 -10 25 -10 25 0$/);
});

test('non-uniform scale on a circle is refused and left for review', () => {
  const d = doc(
    '<g transform="scale(2 1)"><circle id="c" cx="1" cy="1" r="1" data-kind="grave"/></g>',
  );
  const { changes } = repairDocument(d);
  assert.ok(changes.some((c) => /left for review/.test(c.message)));
  assert.equal(d.getElementsByTagName('g')[1].getAttribute('transform'), 'scale(2 1)');
});

test('an arc under a scale is refused', () => {
  assert.equal(transformPathData('M0 0 A 5 5 0 0 1 10 0', [2, 0, 0, 2, 0, 0]), null);
});

test('shapes without an id get one and duplicates are renamed without losing either shape', () => {
  const d = doc(
    '<polygon data-kind="line" points="0,0 1,0 1,1"/><polygon id="x" data-kind="line" points="0,0 1,0 1,1"/><polygon id="x" data-kind="line" points="5,5 6,5 6,6"/>',
  );
  repairDocument(d);
  const ids = [...d.getElementsByTagName('polygon')].map((p) => p.getAttribute('id'));
  assert.deepEqual(ids, ['polygon-1', 'x', 'x-2']);
  assert.ok(serialize(d).includes('points="5,5 6,5 6,6"'));
});

test('a transform on a background item is folded into its placement and the picture stays put', () => {
  const d = doc(
    '<g id="bg" data-asset="a1" data-dx="5" data-dy="5" data-scale="2" transform="translate(10 20) scale(0.5)"><path d="M0 0 L8 0"/></g>',
  );
  repairDocument(d);
  const item = d.getElementsByTagName('g')[1];
  assert.equal(item.getAttribute('transform'), null);
  assert.equal(item.getAttribute('data-scale'), '1');
  assert.equal(item.getAttribute('data-dx'), '12.5');
  assert.equal(item.getAttribute('data-dy'), '22.5');
  // The child keeps its own coordinates: it is drawn at the same spot as before.
  assert.equal(d.getElementsByTagName('path')[0].getAttribute('d'), 'M0 0 L8 0');
});

test('a transform on the background layer moves each item placement', () => {
  const d = doc('<g id="bg-1" data-asset="a1" data-dx="0" data-dy="0"/>');
  d.getElementsByTagName('g')[0].setAttribute('data-layer', 'background');
  d.getElementsByTagName('g')[0].setAttribute('transform', 'translate(3 4)');
  repairDocument(d);
  const item = d.getElementsByTagName('g')[1];
  assert.equal(item.getAttribute('data-dx'), '3');
  assert.equal(item.getAttribute('data-dy'), '4');
  assert.equal(item.getAttribute('data-scale'), '1');
});

test('a rotated background is refused and left for review', () => {
  const d = doc('<g id="bg" data-asset="a1" transform="rotate(10)"><path d="M0 0"/></g>');
  repairDocument(d);
  assert.equal(d.getElementsByTagName('g')[1].getAttribute('transform'), 'rotate(10)');
});

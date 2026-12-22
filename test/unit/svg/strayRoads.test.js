import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, validate } from '../../../src/shared/svg/index.js';
import { repairDocument } from '../../../src/shared/svg/repair.js';
import { ensureLayer } from '../../../src/shared/svg/layers.js';

test('roads and pathways that sit under <svg> are moved into their layers', () => {
  const doc =
    parse(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>
  <path id="r-1" data-kind="road" data-id="1" d="M1 1 L9 9"/>
  <path id="p-1" data-kind="pathway" data-id="1" d="M2 2 L8 8"/>
</svg>`);
  assert.equal(validate(doc).errors.filter((e) => e.rule === 2).length, 2);
  const { changes } = repairDocument(doc);
  assert.equal(changes.filter((c) => /moved from outside/.test(c.message)).length, 2);
  assert.equal(validate(doc).errors.filter((e) => e.rule === 2).length, 0);
  const roads = [...doc.getElementsByTagName('g')].find(
    (g) => g.getAttribute('data-layer') === 'roads',
  );
  assert.equal(roads.getElementsByTagName('path')[0].getAttribute('id'), 'r-1');
});

test('ensureLayer creates a missing layer once and reuses it', () => {
  const doc = parse('<svg xmlns="http://www.w3.org/2000/svg" data-sigma-schema="1"/>');
  const first = ensureLayer(doc, 'roads');
  const second = ensureLayer(doc, 'roads');
  assert.equal(first, second);
  assert.equal(first.getAttribute('data-layer'), 'roads');
  assert.equal(doc.documentElement.getElementsByTagName('g').length, 1);
});

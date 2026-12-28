import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parse } from '../../../src/shared/svg/index.js';
import { ensureAllLayers } from '../../../src/shared/svg/layers.js';
import { LAYER_KINDS } from '../../../src/shared/svg/schema.js';
import {
  addBackgroundItemCommand,
  listBackgroundItems,
} from '../../../src/web/admin/core/editOps.js';

const SECTIONS_ONLY =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">' +
  '<g data-layer="sections"><polygon id="s-1" points="0,0 9,0 9,9"/></g></svg>';

const layerNames = (doc) =>
  [...doc.documentElement.childNodes]
    .filter((n) => n.nodeType === 1)
    .map((n) => n.getAttribute('data-layer'));

describe('a map that lacks layers', () => {
  it('gets them all in drawing order, and keeps its shapes', () => {
    const doc = parse(SECTIONS_ONLY);
    ensureAllLayers(doc);
    ensureAllLayers(doc);
    assert.deepEqual(layerNames(doc), LAYER_KINDS);
    assert.equal(doc.getElementsByTagName('polygon').length, 1);
  });

  it('then takes a background', () => {
    const doc = parse(SECTIONS_ONLY);
    ensureAllLayers(doc);
    addBackgroundItemCommand(doc, { 'data-asset': 'a-1' }).do(doc);
    assert.equal(listBackgroundItems(doc)[0].asset, 'a-1');
  });
});

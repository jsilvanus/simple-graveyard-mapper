import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../../src/shared/svg/index.js';
import { findLayerByName } from '../../../src/web/admin/editor/rowFeaturePanels.js';

test('findLayerByName locates road and pathway layers in xmldom documents', () => {
  const doc = parse(`
    <svg xmlns="http://www.w3.org/2000/svg">
      <g data-layer="background"/>
      <g data-layer="roads"/>
      <g data-layer="pathways"/>
    </svg>
  `);

  assert.equal(findLayerByName(doc, 'roads')?.getAttribute('data-layer'), 'roads');
  assert.equal(findLayerByName(doc, 'pathways')?.getAttribute('data-layer'), 'pathways');
  assert.equal(findLayerByName(doc, 'missing'), null);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../../src/shared/svg/index.js';
import { findLayerByName, getNextRoadId } from '../../../src/web/admin/editor/rowFeaturePanels.js';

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

test('getNextRoadId scans children of the road layer instead of reusing r-1', () => {
  const doc = parse(`
    <svg xmlns="http://www.w3.org/2000/svg">
      <g data-layer="roads">
        <path id="r-1" data-kind="road" data-id="1" d="M0,0L10,10"/>
        <path id="r-7" data-kind="road" data-id="7" d="M20,0L30,10"/>
      </g>
    </svg>
  `);
  assert.equal(getNextRoadId(doc, 'road'), 8);
});

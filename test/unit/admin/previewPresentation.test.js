import assert from 'node:assert/strict';
import test from 'node:test';

import { parse, serialize } from '../../../src/shared/svg/index.js';
import { walkElements } from '../../../src/shared/svg/xml.js';
import {
  applyPreviewPresentation,
  collectPreviewCategories,
  createPreviewState,
} from '../../../src/web/admin/editor/previewPresentation.js';

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">
  <g id="sections" data-layer="sections">
    <polygon id="s-a" data-kind="section" points="0,0 10,0 10,10 0,10"/>
  </g>
  <g id="lines" data-layer="lines">
    <polygon id="l-a-1" data-kind="line" points="0,0 10,0 10,2 0,2"/>
  </g>
  <g id="trees" data-layer="trees">
    <circle id="tree-1" data-kind="tree" cx="5" cy="5" r="1"/>
  </g>
</svg>`;

test('preview categories include sections, grave lines, and each feature type', () => {
  const doc = parse(svg);
  assert.deepEqual(collectPreviewCategories(doc), ['sections', 'graveLines', 'feature:tree']);
});

test('preview presentation applies persistent colors, opacity, and visibility', () => {
  const doc = parse(svg);
  const state = createPreviewState(collectPreviewCategories(doc));
  state.sections.color = '#112233';
  state.sections.opacity = 0.15;
  state['feature:tree'].visible = false;

  applyPreviewPresentation(doc.documentElement, state);
  const output = parse(serialize(doc));
  const elements = [...walkElements(output.documentElement)];
  const section = elements.find((element) => element.getAttribute('id') === 's-a');
  const tree = elements.find((element) => element.getAttribute('id') === 'tree-1');

  assert.match(section.getAttribute('style'), /fill:#112233 !important/);
  assert.match(section.getAttribute('style'), /opacity:0.15 !important/);
  assert.equal(tree.getAttribute('display'), 'none');
});

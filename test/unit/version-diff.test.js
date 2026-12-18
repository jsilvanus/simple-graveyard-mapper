import assert from 'node:assert/strict';
import test from 'node:test';

import { parse } from '../../src/shared/svg/index.js';
import { walkElements } from '../../src/shared/svg/xml.js';
import { createVersionDiffSvg, summarizeVersionDiff } from '../../src/server/maps/versionDiff.js';

const oldSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">
  <g id="sections" data-layer="sections">
    <polygon id="s-n" data-kind="section" data-section="N" points="0,0 10,0 10,10 0,10"/>
  </g>
  <g id="lines" data-layer="lines">
    <polygon id="l-n-1-single" data-kind="line" data-section="N" data-line="1" data-start="1" data-end="3" points="0,0 5,0 5,2 0,2"/>
  </g>
</svg>`;

const newSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">
  <g id="sections" data-layer="sections">
    <polygon id="s-n" data-kind="section" data-section="N" points="0,0 12,0 12,10 0,10"/>
  </g>
  <g id="lines" data-layer="lines">
    <polygon id="l-n-2-single" data-kind="line" data-section="N" data-line="2" data-start="1" data-end="3" points="0,3 5,3 5,5 0,5"/>
  </g>
</svg>`;

test('version summaries group changed sections, added lines, and removed lines', () => {
  assert.deepEqual(summarizeVersionDiff(oldSvg, newSvg), {
    added: ['section N, lines 2'],
    changed: ['section N'],
    removed: ['section N, lines 1'],
  });
});

test('version diff SVG paints old geometry red and new geometry green', () => {
  const svg = createVersionDiffSvg(oldSvg, newSvg);
  const doc = parse(svg);
  const colors = [...walkElements(doc.documentElement)].map((element) => ({
    id: element.getAttribute('id'),
    stroke: element.getAttribute('stroke'),
    style: element.getAttribute('style'),
  }));

  assert.ok(
    colors.some(
      ({ id, stroke, style }) =>
        id === 'l-n-1-single' && stroke === '#dc2626' && style.includes('stroke:#dc2626'),
    ),
  );
  assert.ok(
    colors.some(
      ({ id, stroke, style }) =>
        id === 'l-n-2-single' && stroke === '#16a34a' && style.includes('stroke:#16a34a'),
    ),
  );
  assert.equal(doc.documentElement.getAttribute('data-diff-map'), 'true');
});

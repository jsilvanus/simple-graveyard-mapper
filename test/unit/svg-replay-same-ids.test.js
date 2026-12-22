import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { replayEdits } from '../../src/server/maps/svgReplay.js';

describe('replay keeps geometry for ids that spell a type word', () => {
  const baseSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">
    <g data-layer="lines"></g>
  </svg>`;

  it('a new row whose random suffix reads "row" keeps its points', () => {
    const edits = [
      {
        operation: 'create',
        elementId: 'l-A-9-single-xrow12ab',
        elementType: 'grave_row',
        newGeometry: {
          points: [
            [10, 10],
            [110, 10],
            [110, 20],
            [10, 20],
          ],
        },
        newAttributes: { 'data-line': '9', 'data-section': 'A' },
      },
    ];
    const result = replayEdits(baseSvg, edits);
    assert.ok(result.success);
    assert.match(
      result.svg,
      /<polygon[^>]*id="l-A-9-single-xrow12ab"[^>]*points="10,10 110,10 110,20 10,20"/,
    );
  });

  it('a circle created as a tree keeps its centre and radius', () => {
    const edits = [
      {
        operation: 'create',
        elementId: 'f-tree-2',
        elementType: 'tree',
        newGeometry: { cx: 50, cy: 60, r: 4 },
        newAttributes: {},
      },
    ];
    const result = replayEdits(baseSvg, edits);
    assert.ok(result.success);
    assert.match(result.svg, /<circle[^>]*id="f-tree-2"[^>]*cx="50"[^>]*cy="60"[^>]*r="4"/);
  });
});

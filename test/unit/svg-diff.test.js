/**
 * SVG Diff Engine Tests
 *
 * Tests verify that computeDiff correctly identifies:
 * - Create operations (new elements)
 * - Delete operations (removed elements)
 * - Move operations (geometry changed)
 * - Update operations (attributes changed)
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeDiff, formatDiff } from '../../src/server/maps/svgDiff.js';

describe('SVG Diff Engine', () => {
  describe('Element Creation', () => {
    it('detects creation of a new polygon', () => {
      const oldSvg = `
        <svg id="graveyard" xmlns="http://www.w3.org/2000/svg">
          <polygon id="row-1" points="0,0 100,0 100,100 0,100" />
        </svg>
      `;

      const newSvg = `
        <svg id="graveyard" xmlns="http://www.w3.org/2000/svg">
          <polygon id="row-1" points="0,0 100,0 100,100 0,100" />
          <polygon id="row-2" points="0,100 100,100 100,200 0,200" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 1);
      assert.equal(diffs[0].operation, 'create');
      assert.equal(diffs[0].elementId, 'row-2');
      assert.equal(diffs[0].elementType, 'grave_row');
      assert.equal(diffs[0].oldGeometry, null);
      assert.ok(diffs[0].newGeometry);
      assert.ok(Array.isArray(diffs[0].newGeometry.points));
    });

    it('detects creation of a circle', () => {
      const oldSvg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="feature-1" cx="50" cy="50" r="10" fill="red" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 1);
      assert.equal(diffs[0].operation, 'create');
      assert.equal(diffs[0].elementId, 'feature-1');
      assert.equal(diffs[0].newGeometry.cx, 50);
      assert.equal(diffs[0].newGeometry.cy, 50);
      assert.equal(diffs[0].newGeometry.r, 10);
    });

    it('detects creation with attributes', () => {
      const oldSvg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="feature-1" cx="50" cy="50" r="10" fill="red" stroke="blue" stroke-width="2" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 1);
      assert.ok(diffs[0].newAttributes);
      assert.equal(diffs[0].newAttributes.fill, 'red');
      assert.equal(diffs[0].newAttributes.stroke, 'blue');
      assert.equal(diffs[0].newAttributes['stroke-width'], '2');
    });
  });

  describe('Element Deletion', () => {
    it('detects deletion of a polygon', () => {
      const oldSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <polygon id="row-1" points="0,0 100,0 100,100 0,100" />
          <polygon id="row-2" points="0,100 100,100 100,200 0,200" />
        </svg>
      `;

      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <polygon id="row-1" points="0,0 100,0 100,100 0,100" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 1);
      assert.equal(diffs[0].operation, 'delete');
      assert.equal(diffs[0].elementId, 'row-2');
      assert.equal(diffs[0].newGeometry, null);
      assert.equal(diffs[0].newAttributes, null);
    });

    it('detects deletion of multiple elements', () => {
      const oldSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="f1" cx="10" cy="10" r="5" />
          <circle id="f2" cx="20" cy="20" r="5" />
          <circle id="f3" cx="30" cy="30" r="5" />
        </svg>
      `;

      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="f2" cx="20" cy="20" r="5" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 2);
      const ids = diffs.map((d) => d.elementId).sort();
      assert.deepEqual(ids, ['f1', 'f3']);
      assert.ok(diffs.every((d) => d.operation === 'delete'));
    });
  });

  describe('Element Movement', () => {
    it('detects move of a circle (geometry change only)', () => {
      const oldSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="feature-1" cx="50" cy="50" r="10" fill="red" />
        </svg>
      `;

      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="feature-1" cx="100" cy="100" r="10" fill="red" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 1);
      assert.equal(diffs[0].operation, 'move');
      assert.equal(diffs[0].elementId, 'feature-1');
      assert.deepEqual(diffs[0].oldGeometry, { cx: 50, cy: 50, r: 10 });
      assert.deepEqual(diffs[0].newGeometry, { cx: 100, cy: 100, r: 10 });
      assert.deepEqual(diffs[0].oldAttributes, { fill: 'red' });
      assert.deepEqual(diffs[0].newAttributes, { fill: 'red' });
    });

    it('detects move of a polygon (points change)', () => {
      const oldSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <polygon id="row-1" points="0,0 100,0 100,100 0,100" />
        </svg>
      `;

      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <polygon id="row-1" points="10,10 110,10 110,110 10,110" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 1);
      assert.equal(diffs[0].operation, 'move');
      assert.notDeepEqual(diffs[0].oldGeometry.points, diffs[0].newGeometry.points);
    });

    it('detects resize of a rectangle', () => {
      const oldSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <rect id="grave-1" x="0" y="0" width="50" height="100" />
        </svg>
      `;

      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <rect id="grave-1" x="0" y="0" width="75" height="150" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 1);
      assert.equal(diffs[0].operation, 'move');
    });
  });

  describe('Element Attribute Updates', () => {
    it('detects color change (attribute only)', () => {
      const oldSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="feature-1" cx="50" cy="50" r="10" fill="red" />
        </svg>
      `;

      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="feature-1" cx="50" cy="50" r="10" fill="blue" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 1);
      assert.equal(diffs[0].operation, 'update');
      assert.equal(diffs[0].elementId, 'feature-1');
      assert.deepEqual(diffs[0].oldAttributes, { fill: 'red' });
      assert.deepEqual(diffs[0].newAttributes, { fill: 'blue' });
      assert.deepEqual(diffs[0].oldGeometry, diffs[0].newGeometry);
    });

    it('detects stroke style change', () => {
      const oldSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <polygon id="row-1" points="0,0 100,0 100,100 0,100" stroke="black" stroke-width="1" />
        </svg>
      `;

      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <polygon id="row-1" points="0,0 100,0 100,100 0,100" stroke="red" stroke-width="3" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 1);
      assert.equal(diffs[0].operation, 'update');
      assert.equal(diffs[0].newAttributes.stroke, 'red');
      assert.equal(diffs[0].newAttributes['stroke-width'], '3');
    });
  });

  describe('Combined Changes', () => {
    it('detects both geometry and attribute changes as update', () => {
      const oldSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="feature-1" cx="50" cy="50" r="10" fill="red" />
        </svg>
      `;

      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="feature-1" cx="100" cy="100" r="10" fill="blue" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 1);
      assert.equal(diffs[0].operation, 'update');
    });

    it('handles complex scenario with multiple operations', () => {
      const oldSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <polygon id="row-1" points="0,0 100,0 100,100 0,100" fill="white" />
          <polygon id="row-2" points="0,100 100,100 100,200 0,200" fill="white" />
          <circle id="feature-1" cx="50" cy="50" r="5" fill="red" />
        </svg>
      `;

      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <polygon id="row-1" points="0,0 100,0 100,100 0,100" fill="lightgray" />
          <polygon id="row-2" points="10,100 110,100 110,210 10,210" fill="white" />
          <circle id="feature-2" cx="150" cy="150" r="5" fill="green" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 4);

      const byOp = {};
      diffs.forEach((d) => {
        byOp[d.operation] = byOp[d.operation] || [];
        byOp[d.operation].push(d);
      });

      assert.equal(byOp.delete.length, 1);
      assert.equal(byOp.delete[0].elementId, 'feature-1');

      assert.equal(byOp.update.length, 1);
      assert.equal(byOp.update[0].elementId, 'row-1');

      assert.equal(byOp.move.length, 1);
      assert.equal(byOp.move[0].elementId, 'row-2');

      assert.equal(byOp.create.length, 1);
      assert.equal(byOp.create[0].elementId, 'feature-2');
    });
  });

  describe('No Changes', () => {
    it('returns empty array when SVGs are identical', () => {
      const svg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <polygon id="row-1" points="0,0 100,0 100,100 0,100" fill="white" stroke="black" stroke-width="2" />
          <circle id="feature-1" cx="50" cy="50" r="5" fill="red" />
        </svg>
      `;

      const diffs = computeDiff(svg, svg);
      assert.equal(diffs.length, 0);
    });

    it('detects no changes when elements have different whitespace', () => {
      const svg1 = `<svg xmlns="http://www.w3.org/2000/svg"><circle id="f1" cx="50" cy="50" r="10" /></svg>`;
      const svg2 = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="f1" cx="50" cy="50" r="10" />
        </svg>
      `;

      const diffs = computeDiff(svg1, svg2);
      assert.equal(diffs.length, 0);
    });
  });

  describe('Floating Point Precision', () => {
    it('handles floating point coordinates with tolerance', () => {
      const oldSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="feature-1" cx="50.00" cy="50.00" r="10.00" />
        </svg>
      `;

      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="feature-1" cx="50.005" cy="50.005" r="10.001" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      // Should not detect difference due to 0.01 tolerance
      assert.equal(diffs.length, 0);
    });

    it('detects significant floating point changes', () => {
      const oldSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="feature-1" cx="50" cy="50" r="10" />
        </svg>
      `;

      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <circle id="feature-1" cx="50.5" cy="50.5" r="10" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 1);
      assert.equal(diffs[0].operation, 'move');
    });
  });

  describe('Element Type Inference', () => {
    it('infers element type from id', () => {
      const oldSvg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <polygon id="section-1" points="0,0 100,0 100,100 0,100" />
          <polygon id="row-5" points="0,100 100,100 100,200 0,200" />
          <circle id="grave-10" cx="50" cy="150" r="5" />
          <circle id="feature-3" cx="150" cy="50" r="3" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      const byId = {};
      diffs.forEach((d) => {
        byId[d.elementId] = d.elementType;
      });

      assert.equal(byId['section-1'], 'section');
      assert.equal(byId['row-5'], 'grave_row');
      assert.equal(byId['grave-10'], 'grave');
      assert.equal(byId['feature-3'], 'feature');
    });

    it('uses data-type attribute if present', () => {
      const oldSvg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <polygon id="custom-1" data-type="special_section" points="0,0 100,0 100,100 0,100" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs[0].elementType, 'special_section');
    });
  });

  describe('Format Diff Utility', () => {
    it('formats create operation', () => {
      const diff = {
        operation: 'create',
        elementId: 'row-1',
        elementType: 'grave_row',
        newGeometry: { points: [[0, 0]] },
      };

      const formatted = formatDiff(diff);
      assert.ok(formatted.includes('CREATE'));
      assert.ok(formatted.includes('grave_row'));
      assert.ok(formatted.includes('row-1'));
    });

    it('formats move operation with geometry', () => {
      const diff = {
        operation: 'move',
        elementId: 'feature-1',
        elementType: 'feature',
        oldGeometry: { cx: 50, cy: 50 },
        newGeometry: { cx: 100, cy: 100 },
      };

      const formatted = formatDiff(diff);
      assert.ok(formatted.includes('MOVE'));
      assert.ok(formatted.includes('feature-1'));
    });
  });

  describe('SVG Parsing Robustness', () => {
    it('handles SVG with namespaces', () => {
      const svg = `
        <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
          <circle id="f1" cx="50" cy="50" r="10" />
        </svg>
      `;

      const diffs = computeDiff(svg, svg);
      assert.equal(diffs.length, 0);
    });

    it('handles SVG with style attributes', () => {
      const oldSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <polygon id="row-1" points="0,0 100,0 100,100 0,100" style="fill:white;stroke:black" />
        </svg>
      `;

      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <polygon id="row-1" points="0,0 100,0 100,100 0,100" style="fill:lightgray;stroke:black" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 1);
      assert.equal(diffs[0].operation, 'update');
    });

    it('handles path elements with d attribute', () => {
      const oldSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <path id="line-1" d="M 0 0 L 100 100" stroke="black" />
        </svg>
      `;

      const newSvg = `
        <svg xmlns="http://www.w3.org/2000/svg">
          <path id="line-1" d="M 0 0 L 150 150" stroke="black" />
        </svg>
      `;

      const diffs = computeDiff(oldSvg, newSvg);
      assert.equal(diffs.length, 1);
      assert.equal(diffs[0].operation, 'move');
      assert.equal(diffs[0].oldGeometry.d, 'M 0 0 L 100 100');
      assert.equal(diffs[0].newGeometry.d, 'M 0 0 L 150 150');
    });
  });
});

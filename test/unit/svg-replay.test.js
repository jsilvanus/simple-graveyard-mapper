/**
 * SVG Edit Replay Engine Tests
 *
 * Tests verify that replayEdits correctly applies operations to SVG
 * and that the round-trip (diff + replay) is lossless.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { replayEdits, reverseDiff } from '../../src/server/maps/svgReplay.js';

describe('SVG Edit Replay Engine', () => {
  const baseSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">
    <polygon id="row-1" points="0,0 100,0 100,100 0,100" fill="white" stroke="black" />
  </svg>`;

  describe('CREATE operation', () => {
    it('creates a new circle element', () => {
      const edits = [
        {
          operation: 'create',
          elementId: 'feature-1',
          elementType: 'circle',
          newGeometry: { cx: 50, cy: 50, r: 10 },
          newAttributes: { fill: 'red' },
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(result.success);
      assert.ok(result.svg);
      assert.ok(result.svg.includes('id="feature-1"'));
      assert.ok(result.svg.includes('cx="50"'));
      assert.ok(result.svg.includes('cy="50"'));
      assert.ok(result.svg.includes('r="10"'));
      assert.ok(result.svg.includes('fill="red"'));
    });

    it('creates a new polygon element', () => {
      const edits = [
        {
          operation: 'create',
          elementId: 'row-2',
          elementType: 'polygon',
          newGeometry: {
            points: [
              [0, 100],
              [100, 100],
              [100, 200],
              [0, 200],
            ],
          },
          newAttributes: { fill: 'white', stroke: 'black' },
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(result.success);
      assert.ok(result.svg.includes('id="row-2"'));
      assert.ok(result.svg.includes('points="0,100 100,100 100,200 0,200"'));
    });

    it('handles multiple creates', () => {
      const edits = [
        {
          operation: 'create',
          elementId: 'feature-1',
          elementType: 'circle',
          newGeometry: { cx: 50, cy: 50, r: 10 },
          newAttributes: null,
        },
        {
          operation: 'create',
          elementId: 'feature-2',
          elementType: 'circle',
          newGeometry: { cx: 150, cy: 150, r: 5 },
          newAttributes: null,
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(result.success);
      assert.ok(result.svg.includes('id="feature-1"'));
      assert.ok(result.svg.includes('id="feature-2"'));
    });
  });

  describe('DELETE operation', () => {
    it('deletes an existing element', () => {
      const edits = [
        {
          operation: 'delete',
          elementId: 'row-1',
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(result.success);
      assert.ok(!result.svg.includes('id="row-1"'));
    });

    it('reports error when deleting non-existent element', () => {
      const edits = [
        {
          operation: 'delete',
          elementId: 'row-999',
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(!result.success);
      assert.equal(result.errors.length, 1);
      assert.ok(result.errors[0].includes('delete'));
    });
  });

  describe('MOVE operation', () => {
    it('updates element geometry', () => {
      const edits = [
        {
          operation: 'move',
          elementId: 'row-1',
          elementType: 'polygon',
          newGeometry: {
            points: [
              [10, 10],
              [110, 10],
              [110, 110],
              [10, 110],
            ],
          },
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(result.success);
      assert.ok(result.svg.includes('id="row-1"'));
      assert.ok(result.svg.includes('points="10,10 110,10 110,110 10,110"'));
      assert.ok(result.svg.includes('fill="white"')); // Attributes preserved
    });

    it('updates circle position', () => {
      const baseSvgWithCircle = `<svg xmlns="http://www.w3.org/2000/svg">
        <circle id="feature-1" cx="50" cy="50" r="10" fill="red" />
      </svg>`;

      const edits = [
        {
          operation: 'move',
          elementId: 'feature-1',
          elementType: 'circle',
          newGeometry: { cx: 100, cy: 100, r: 10 },
        },
      ];

      const result = replayEdits(baseSvgWithCircle, edits);
      assert.ok(result.success);
      assert.ok(result.svg.includes('cx="100"'));
      assert.ok(result.svg.includes('cy="100"'));
      assert.ok(result.svg.includes('fill="red"')); // Attributes preserved
    });

    it('reports error when moving non-existent element', () => {
      const edits = [
        {
          operation: 'move',
          elementId: 'row-999',
          elementType: 'polygon',
          newGeometry: { points: [[0, 0]] },
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(!result.success);
    });
  });

  describe('UPDATE operation', () => {
    it('updates element attributes', () => {
      const edits = [
        {
          operation: 'update',
          elementId: 'row-1',
          newAttributes: { fill: 'lightgray', 'stroke-width': '3' },
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(result.success);
      assert.ok(result.svg.includes('fill="lightgray"'));
      assert.ok(result.svg.includes('stroke-width="3"'));
      assert.ok(result.svg.includes('stroke="black"')); // Other attributes preserved
    });

    it('reports error when updating non-existent element', () => {
      const edits = [
        {
          operation: 'update',
          elementId: 'row-999',
          newAttributes: { fill: 'red' },
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(!result.success);
    });
  });

  describe('Combined operations', () => {
    it('applies multiple different operations in sequence', () => {
      const edits = [
        {
          operation: 'create',
          elementId: 'feature-1',
          elementType: 'circle',
          newGeometry: { cx: 50, cy: 50, r: 10 },
          newAttributes: { fill: 'red' },
        },
        {
          operation: 'update',
          elementId: 'row-1',
          newAttributes: { fill: 'lightgray' },
        },
        {
          operation: 'move',
          elementId: 'row-1',
          elementType: 'polygon',
          newGeometry: {
            points: [
              [10, 10],
              [110, 10],
              [110, 110],
              [10, 110],
            ],
          },
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(result.success);
      assert.ok(result.svg.includes('id="feature-1"'));
      assert.ok(result.svg.includes('fill="lightgray"'));
      assert.ok(result.svg.includes('points="10,10 110,10 110,110 10,110"'));
    });

    it('handles create then delete of same element', () => {
      const edits = [
        {
          operation: 'create',
          elementId: 'row-2',
          elementType: 'polygon',
          newGeometry: {
            points: [
              [0, 100],
              [100, 100],
              [100, 200],
              [0, 200],
            ],
          },
          newAttributes: null,
        },
        {
          operation: 'delete',
          elementId: 'row-2',
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(result.success);
      assert.ok(!result.svg.includes('id="row-2"'));
    });
  });

  describe('Error handling', () => {
    it('continues applying edits after errors', () => {
      const edits = [
        {
          operation: 'delete',
          elementId: 'row-999', // This will fail
        },
        {
          operation: 'create',
          elementId: 'feature-1',
          elementType: 'circle',
          newGeometry: { cx: 50, cy: 50, r: 10 },
          newAttributes: null,
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(!result.success); // Some edits failed
      assert.equal(result.errors.length, 1);
      assert.ok(result.svg.includes('id="feature-1"')); // But other edits succeeded
    });

    it('handles invalid operation type', () => {
      const edits = [
        {
          operation: 'unknown',
          elementId: 'row-1',
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(!result.success);
      assert.ok(result.errors.length > 0);
    });

    it('handles malformed base SVG', () => {
      const result = replayEdits('not valid xml', []);
      assert.ok(!result.success);
      assert.ok(result.svg === null);
    });
  });

  describe('Geometric shapes', () => {
    it('handles rect creation and update', () => {
      const edits = [
        {
          operation: 'create',
          elementId: 'grave-1',
          elementType: 'rect',
          newGeometry: { x: 0, y: 0, width: 50, height: 100 },
          newAttributes: { fill: 'white' },
        },
        {
          operation: 'move',
          elementId: 'grave-1',
          elementType: 'rect',
          newGeometry: { x: 10, y: 10, width: 60, height: 110 },
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(result.success);
      assert.ok(result.svg.includes('x="10"'));
      assert.ok(result.svg.includes('y="10"'));
      assert.ok(result.svg.includes('width="60"'));
      assert.ok(result.svg.includes('height="110"'));
    });

    it('handles line creation', () => {
      const edits = [
        {
          operation: 'create',
          elementId: 'line-1',
          elementType: 'line',
          newGeometry: { x1: 0, y1: 0, x2: 100, y2: 100 },
          newAttributes: { stroke: 'black' },
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(result.success);
      assert.ok(result.svg.includes('x1="0"'));
      assert.ok(result.svg.includes('y1="0"'));
      assert.ok(result.svg.includes('x2="100"'));
      assert.ok(result.svg.includes('y2="100"'));
    });

    it('handles path element with d attribute', () => {
      const edits = [
        {
          operation: 'create',
          elementId: 'path-1',
          elementType: 'path',
          newGeometry: { d: 'M 0 0 L 100 100' },
          newAttributes: { stroke: 'black' },
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(result.success);
      assert.ok(result.svg.includes('d="M 0 0 L 100 100"'));
    });
  });

  describe('reverseDiff utility', () => {
    it('reverses a create into delete', () => {
      const diff = {
        operation: 'create',
        elementId: 'row-1',
        elementType: 'polygon',
        oldGeometry: null,
        newGeometry: { points: [[0, 0]] },
        oldAttributes: null,
        newAttributes: { fill: 'white' },
      };

      const reversed = reverseDiff(diff);
      assert.equal(reversed.operation, 'delete');
      assert.equal(reversed.elementId, 'row-1');
      assert.equal(reversed.oldGeometry, diff.newGeometry);
      assert.equal(reversed.newGeometry, null);
    });

    it('reverses a delete into create', () => {
      const diff = {
        operation: 'delete',
        elementId: 'row-1',
        elementType: 'polygon',
        oldGeometry: { points: [[0, 0]] },
        newGeometry: null,
        oldAttributes: { fill: 'white' },
        newAttributes: null,
      };

      const reversed = reverseDiff(diff);
      assert.equal(reversed.operation, 'create');
      assert.equal(reversed.oldGeometry, null);
      assert.equal(reversed.newGeometry, diff.oldGeometry);
    });

    it('reverses a move operation', () => {
      const diff = {
        operation: 'move',
        elementId: 'row-1',
        elementType: 'polygon',
        oldGeometry: {
          points: [
            [0, 0],
            [100, 0],
          ],
        },
        newGeometry: {
          points: [
            [10, 10],
            [110, 10],
          ],
        },
        oldAttributes: null,
        newAttributes: null,
      };

      const reversed = reverseDiff(diff);
      assert.equal(reversed.operation, 'move');
      assert.deepEqual(reversed.oldGeometry, diff.newGeometry);
      assert.deepEqual(reversed.newGeometry, diff.oldGeometry);
    });

    it('reverses an update operation', () => {
      const diff = {
        operation: 'update',
        elementId: 'row-1',
        elementType: 'polygon',
        oldGeometry: null,
        newGeometry: null,
        oldAttributes: { fill: 'white' },
        newAttributes: { fill: 'gray' },
      };

      const reversed = reverseDiff(diff);
      assert.equal(reversed.operation, 'update');
      assert.deepEqual(reversed.oldAttributes, diff.newAttributes);
      assert.deepEqual(reversed.newAttributes, diff.oldAttributes);
    });
  });

  describe('Round-trip verification', () => {
    it('replay produces valid SVG with proper structure', () => {
      const edits = [
        {
          operation: 'create',
          elementId: 'row-2',
          elementType: 'polygon',
          newGeometry: {
            points: [
              [0, 100],
              [100, 100],
              [100, 200],
              [0, 200],
            ],
          },
          newAttributes: { fill: 'white' },
        },
      ];

      const result = replayEdits(baseSvg, edits);
      assert.ok(result.success);
      assert.ok(result.svg.startsWith('<svg'));
      assert.ok(result.svg.includes('</svg>'));
      assert.ok(result.svg.includes('xmlns="http://www.w3.org/2000/svg"'));
    });
  });
});

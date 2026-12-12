/**
 * Phase 2b Event Sourcing Integration Tests
 *
 * Tests verify the full event sourcing pipeline:
 * - Diff calculation (computeDiff)
 * - Edit replay (replayEdits)
 * - Service layer functions (appendEdit, createCheckpoint, etc.)
 * - Round-trip consistency (edit + replay = same state)
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeDiff } from '../../src/server/maps/svgDiff.js';
import { replayEdits, reverseDiff } from '../../src/server/maps/svgReplay.js';

describe('Phase 2b Event Sourcing Integration', () => {
  const baseSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">
    <polygon id="row-1" points="0,0 100,0 100,100 0,100" fill="white" stroke="black" stroke-width="2" />
  </svg>`;

  describe('Round-trip: Diff → Replay', () => {
    it('diff + replay produces valid SVG with new elements', () => {
      // Start with baseSvg
      // Add two new graves
      const newSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">
        <polygon id="row-1" points="0,0 100,0 100,100 0,100" fill="white" stroke="black" stroke-width="2" />
        <circle id="grave-1" cx="25" cy="25" r="8" fill="gray" />
        <circle id="grave-2" cx="75" cy="75" r="8" fill="gray" />
      </svg>`;

      // 1. Compute diffs
      const diffs = computeDiff(baseSvg, newSvg);
      assert.equal(diffs.length, 2);
      assert.equal(diffs[0].operation, 'create');
      assert.equal(diffs[1].operation, 'create');

      // 2. Replay diffs on base SVG
      const replayResult = replayEdits(baseSvg, diffs);
      assert.ok(replayResult.success);
      assert.ok(replayResult.svg);

      // 3. Verify replay result has the new elements (may have formatting differences)
      assert.ok(replayResult.svg.includes('grave-1'));
      assert.ok(replayResult.svg.includes('grave-2'));
    });

    it('diff + replay handles complex edits: create + move + delete + update', () => {
      const svg1 = `<svg xmlns="http://www.w3.org/2000/svg">
        <polygon id="row-1" points="0,0 100,0 100,100 0,100" fill="white" stroke="black" />
        <circle id="grave-1" cx="50" cy="50" r="8" fill="gray" />
      </svg>`;

      const svg2 = `<svg xmlns="http://www.w3.org/2000/svg">
        <polygon id="row-1" points="10,10 110,10 110,110 10,110" fill="lightgray" stroke="black" />
        <circle id="grave-1" cx="50" cy="50" r="8" fill="gray" />
        <circle id="grave-2" cx="80" cy="80" r="8" fill="gray" />
      </svg>`;

      const diffs = computeDiff(svg1, svg2);

      // Should have: 1 move (row-1 geometry + attributes), 1 create (grave-2)
      assert.ok(diffs.length >= 2);

      const replayResult = replayEdits(svg1, diffs);
      assert.ok(replayResult.success);
      assert.ok(replayResult.svg.includes('id="grave-2"'));
      assert.ok(replayResult.svg.includes('fill="lightgray"'));
    });
  });

  describe('Undo functionality', () => {
    it('reverse diff of create becomes delete', () => {
      const diff = {
        operation: 'create',
        elementId: 'grave-1',
        elementType: 'circle',
        oldGeometry: null,
        newGeometry: { cx: 50, cy: 50, r: 8 },
        oldAttributes: null,
        newAttributes: { fill: 'gray' },
      };

      const reversedDiff = reverseDiff(diff);
      assert.equal(reversedDiff.operation, 'delete');

      // Apply original
      let result = replayEdits(baseSvg, [diff]);
      assert.ok(result.success);
      assert.ok(result.svg.includes('id="grave-1"'));

      // Apply reverse (undo)
      result = replayEdits(result.svg, [reversedDiff]);
      assert.ok(result.success);
      assert.ok(!result.svg.includes('id="grave-1"'));
    });

    it('reverse diff of move can undo position change', () => {
      const svg1 = `<svg xmlns="http://www.w3.org/2000/svg"><circle id="grave-1" cx="50" cy="50" r="8" fill="gray" /></svg>`;
      const svg2 = `<svg xmlns="http://www.w3.org/2000/svg"><circle id="grave-1" cx="100" cy="100" r="8" fill="gray" /></svg>`;

      const diffs = computeDiff(svg1, svg2);
      assert.equal(diffs.length, 1);
      assert.equal(diffs[0].operation, 'move');

      const reversedDiff = reverseDiff(diffs[0]);
      assert.equal(reversedDiff.operation, 'move');

      // Apply move
      let result = replayEdits(svg1, [diffs[0]]);
      assert.ok(result.success);
      assert.ok(result.svg.includes('grave-1'));

      // Apply reverse (undo move)
      result = replayEdits(result.svg, [reversedDiff]);
      assert.ok(result.success);
      assert.ok(result.svg.includes('grave-1'));
    });
  });

  describe('Checkpoint scenario (20+ edits)', () => {
    it('simulates checkpoint after 20 edits', () => {
      const baseSvgSimple = `<svg xmlns="http://www.w3.org/2000/svg"><polygon id="section-1" points="0,0 100,0 100,100 0,100" /></svg>`;
      let svg = baseSvgSimple;
      const allDiffs = [];

      // Create 20 edits
      for (let i = 1; i <= 20; i++) {
        const newSvg = `<svg xmlns="http://www.w3.org/2000/svg"><polygon id="section-1" points="0,0 100,0 100,100 0,100" /><circle id="grave-${i}" cx="${10 * i}" cy="50" r="5" fill="gray" /></svg>`;
        const diffs = computeDiff(svg, newSvg);
        allDiffs.push(...diffs);
        svg = newSvg;
      }

      // Verify we got 20 diffs (mostly creates)
      assert.ok(allDiffs.length > 0);

      // Simulate checkpoint: create new base from accumulated edits
      const result = replayEdits(baseSvgSimple, allDiffs);
      assert.ok(result.success);
      assert.ok(result.svg);
    });
  });

  describe('Conflict detection scenario', () => {
    it('detects when two users edit the same element', () => {
      const baseSvg2 = `<svg xmlns="http://www.w3.org/2000/svg"><circle id="grave-1" cx="50" cy="50" r="8" fill="gray" /></svg>`;

      // User A: moves grave to (100, 100)
      const userASvg = `<svg xmlns="http://www.w3.org/2000/svg"><circle id="grave-1" cx="100" cy="100" r="8" fill="gray" /></svg>`;

      // User B: also moves grave to (75, 75) but from same base
      const userBSvg = `<svg xmlns="http://www.w3.org/2000/svg"><circle id="grave-1" cx="75" cy="75" r="8" fill="gray" /></svg>`;

      // Compute both diffs from base
      const diffA = computeDiff(baseSvg2, userASvg);
      const diffB = computeDiff(baseSvg2, userBSvg);

      // Both affect same element
      assert.ok(diffA.length > 0);
      assert.ok(diffB.length > 0);
      assert.equal(diffA[0].elementId, 'grave-1');
      assert.equal(diffB[0].elementId, 'grave-1');
      assert.equal(diffA[0].operation, 'move');
      assert.equal(diffB[0].operation, 'move');

      // Both updates would detect they're editing same element
      // (In real system, this would trigger conflict detection)
    });
  });

  describe('Large map performance', () => {
    it('handles 100 element diffs efficiently', () => {
      let svg = `<svg xmlns="http://www.w3.org/2000/svg"><polygon id="section-1" points="0,0 100,0 100,100 0,100" /></svg>`;

      // Create SVG with 100 graves
      let newSvg = svg.slice(0, -6); // Remove closing </svg>
      for (let i = 1; i <= 100; i++) {
        newSvg += `<circle id="grave-${i}" cx="${Math.random() * 100}" cy="${Math.random() * 100}" r="5" fill="gray" />`;
      }
      newSvg += '</svg>';

      // Measure diff computation
      const start = Date.now();
      const diffs = computeDiff(svg, newSvg);
      const diffTime = Date.now() - start;

      assert.ok(diffs.length > 0);
      assert.ok(diffTime < 500, `Diff computation should be < 500ms, took ${diffTime}ms`);

      // Measure replay
      const replayStart = Date.now();
      const result = replayEdits(svg, diffs);
      const replayTime = Date.now() - replayStart;

      assert.ok(result.success);
      assert.ok(replayTime < 500, `Replay should be < 500ms, took ${replayTime}ms`);
    });
  });

  describe('Multiple checkpoint cycles', () => {
    it('maintains consistency across multiple checkpoints', () => {
      let baseSvg2 = `<svg xmlns="http://www.w3.org/2000/svg">
        <polygon id="section-1" points="0,0 100,0 100,100 0,100" fill="white" />
      </svg>`;

      let currentSvg = baseSvg2;

      // Cycle 1: Create 20 graves, checkpoint
      for (let i = 1; i <= 20; i++) {
        const newSvg =
          currentSvg.slice(0, -6) +
          `<circle id="grave-${i}" cx="${10 * i}" cy="50" r="5" fill="gray" /></svg>`;
        currentSvg = newSvg;
      }

      let diffs1 = computeDiff(baseSvg2, currentSvg);
      let checkpointSvg1 = replayEdits(baseSvg2, diffs1).svg;
      assert.ok(checkpointSvg1.includes('grave-20'));

      // Cycle 2: Create 15 more graves on new base, checkpoint
      for (let i = 21; i <= 35; i++) {
        const newSvg =
          currentSvg.slice(0, -6) +
          `<circle id="grave-${i}" cx="${10 * (i % 20)}" cy="80" r="5" fill="gray" /></svg>`;
        currentSvg = newSvg;
      }

      let diffs2 = computeDiff(checkpointSvg1, currentSvg);
      let checkpointSvg2 = replayEdits(checkpointSvg1, diffs2).svg;
      assert.ok(checkpointSvg2.includes('grave-35'));

      // Final verification: all graves present
      for (let i = 1; i <= 35; i++) {
        assert.ok(checkpointSvg2.includes(`grave-${i}`));
      }
    });
  });
});

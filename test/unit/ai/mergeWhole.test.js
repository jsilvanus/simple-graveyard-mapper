import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keepInSection, mergeCropResults } from '../../../src/server/ai/merge.js';

/** A row from (x, y), length L, thickness 60, upright, in crop pixels. */
function row(x, y, length, { cut = false } = {}) {
  return {
    corners: [
      [x, y],
      [x + length, y],
      [x + length, y + 60],
      [x, y + 60],
    ],
    graves: 10,
    label: '7',
    number_low: 1,
    number_high: 10,
    first_grave: 'left',
    certainty: 'high',
    cut_off: cut,
  };
}

describe('mergeCropResults for whole rows', () => {
  it('keeps a whole sighting over a cut piece of the same row, without a parts mark', () => {
    const out = mergeCropResults([
      { crop: { x: 0, y: 0 }, kind: 'read', rows: [row(100, 100, 400, { cut: true })] },
      { crop: { x: 50, y: 50 }, kind: 'read', rows: [row(50, 50, 400)] },
    ]);
    assert.equal(out.length, 1);
    assert.equal(out[0].cut_off, false);
    assert.equal(out[0].parts, undefined);
  });

  it('marks a row joined from pieces as cut off and read in parts', () => {
    const out = mergeCropResults([
      { crop: { x: 0, y: 0 }, kind: 'read', rows: [row(100, 100, 200, { cut: true })] },
      { crop: { x: 200, y: 0 }, kind: 'read', rows: [row(40, 100, 200, { cut: true })] },
    ]);
    assert.equal(out.length, 1);
    assert.equal(out[0].cut_off, true);
    assert.equal(out[0].parts, true);
  });

  it('does not join two cut pieces while joinCut is off, so they wait for the last pass', () => {
    const results = [
      { crop: { x: 0, y: 0 }, kind: 'read', rows: [row(100, 100, 200, { cut: true })] },
      { crop: { x: 200, y: 0 }, kind: 'read', rows: [row(40, 100, 200, { cut: true })] },
    ];
    assert.equal(mergeCropResults(results, { joinCut: false }).length, 2);
    assert.equal(mergeCropResults(results, { joinCut: true }).length, 1);
  });

  it('never makes a suggestion from a find image', () => {
    const out = mergeCropResults([
      { crop: { x: 0, y: 0 }, kind: 'find', rows: [row(100, 100, 400)] },
    ]);
    assert.equal(out.length, 0);
  });

  it('keeps the old behaviour for results with no kind', () => {
    const out = mergeCropResults([{ crop: { x: 0, y: 0 }, rows: [row(100, 100, 400)] }]);
    assert.equal(out.length, 1);
    assert.equal(out[0].id, 'r1');
  });
});

describe('keepInSection', () => {
  const rect = { x: 0, y: 0, width: 1000, height: 500 };
  it('drops a row centred more than the margin outside the section', () => {
    const inside = {
      corners: [
        [100, 100],
        [300, 100],
        [300, 160],
        [100, 160],
      ],
    };
    const far = {
      corners: [
        [1200, 100],
        [1400, 100],
        [1400, 160],
        [1200, 160],
      ],
    };
    const near = {
      corners: [
        [1000, 100],
        [1080, 100],
        [1080, 160],
        [1000, 160],
      ],
    };
    const kept = keepInSection([inside, far, near], rect, 60);
    assert.deepEqual(kept, [inside, near]);
  });
});

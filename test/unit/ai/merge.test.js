import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeCropResults } from '../../../src/server/ai/merge.js';

const row = (box, overrides = {}) => ({
  box,
  angle_deg: 0,
  graves: 10,
  label: null,
  number_low: null,
  number_high: null,
  first_grave: 'unknown',
  certainty: 'medium',
  cut_off: false,
  ...overrides,
});

describe('mergeCropResults', () => {
  it('keeps one suggestion for a row seen in two overlapping crops', () => {
    const merged = mergeCropResults([
      { crop: { x: 0, y: 0 }, rows: [row([100, 100, 300, 140])] },
      { crop: { x: 150, y: 0 }, rows: [row([-50, 100, 150, 140])] },
    ]);
    assert.equal(merged.length, 1);
    assert.deepEqual(merged[0].rect, { x0: 100, y0: 100, x1: 300, y1: 140 });
  });

  it('keeps the sighting that is not cut off', () => {
    const merged = mergeCropResults([
      {
        crop: { x: 0, y: 0 },
        rows: [row([100, 100, 300, 140], { cut_off: true, certainty: 'high' })],
      },
      { crop: { x: 150, y: 0 }, rows: [row([-50, 100, 150, 140], { certainty: 'low' })] },
    ]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].cut_off, false);
    assert.equal(merged[0].certainty, 'low');
  });

  it('joins two cut-off sightings of one collinear row and leaves its count unknown', () => {
    const merged = mergeCropResults([
      {
        crop: { x: 0, y: 0 },
        rows: [row([100, 100, 300, 140], { cut_off: true, number_low: 3, first_grave: 'left' })],
      },
      {
        crop: { x: 200, y: 0 },
        rows: [row([-20, 100, 180, 140], { cut_off: true, number_high: 9, first_grave: 'right' })],
      },
    ]);
    assert.equal(merged.length, 1);
    assert.deepEqual(merged[0].rect, { x0: 100, y0: 100, x1: 380, y1: 140 });
    assert.equal(merged[0].graves, null);
    assert.equal(merged[0].cut_off, true);
    assert.equal(merged[0].number_low, 3);
    assert.equal(merged[0].number_high, 9);
    assert.equal(merged[0].first_grave, 'unknown');
  });

  it('does not join two rows that share a long side (80 px high, 10 px overlap)', () => {
    const merged = mergeCropResults([
      { crop: { x: 0, y: 0 }, rows: [row([100, 100, 400, 180])] },
      { crop: { x: 0, y: 0 }, rows: [row([100, 170, 400, 250])] },
    ]);
    assert.equal(merged.length, 2);
  });

  it('keeps rows that differ in angle apart', () => {
    const merged = mergeCropResults([
      { crop: { x: 0, y: 0 }, rows: [row([100, 100, 300, 140], { angle_deg: 0 })] },
      { crop: { x: 0, y: 0 }, rows: [row([100, 100, 300, 140], { angle_deg: 40 })] },
    ]);
    assert.equal(merged.length, 2);
  });

  it('keeps two parallel tilted rows 80 px apart, one from each crop, as two rows', () => {
    // 600 x 80 rows at 30 degrees: their boxes overlap by about three quarters.
    const merged = mergeCropResults([
      { crop: { x: 0, y: 0 }, rows: [row([120, 215, 680, 585], { angle_deg: 30 })] },
      { crop: { x: 0, y: 0 }, rows: [row([80, 284, 640, 654], { angle_deg: 30 })] },
    ]);
    assert.equal(merged.length, 2);
  });

  it('keeps one tilted row seen in two crops as one row', () => {
    const merged = mergeCropResults([
      { crop: { x: 0, y: 0 }, rows: [row([120, 215, 680, 585], { angle_deg: 30 })] },
      { crop: { x: 50, y: 0 }, rows: [row([75, 218, 635, 588], { angle_deg: 30 })] },
    ]);
    assert.equal(merged.length, 1);
  });

  it('joins a 2000 px row cut into two pieces that overlap by 350 px', () => {
    // Share of the smaller piece is only about 0.39, so only the cut-off rule joins them.
    const merged = mergeCropResults([
      { crop: { x: 0, y: 0 }, rows: [row([100, 100, 1450, 180], { cut_off: true, graves: 4 })] },
      { crop: { x: 1100, y: 0 }, rows: [row([0, 100, 900, 180], { cut_off: true, graves: 4 })] },
    ]);
    assert.equal(merged.length, 1);
    assert.deepEqual(merged[0].rect, { x0: 100, y0: 100, x1: 2000, y1: 180 });
    assert.equal(merged[0].graves, null);
    assert.equal(merged[0].cut_off, true);
  });

  it('joins the same long row cut into two vertical pieces, angles 89 and -89', () => {
    const merged = mergeCropResults([
      {
        crop: { x: 0, y: 0 },
        rows: [row([100, 100, 204, 1450], { angle_deg: 89, cut_off: true })],
      },
      {
        crop: { x: 0, y: 1100 },
        rows: [row([100, 0, 204, 900], { angle_deg: -89, cut_off: true })],
      },
    ]);
    assert.equal(merged.length, 1);
    assert.deepEqual(merged[0].rect, { x0: 100, y0: 100, x1: 204, y1: 2000 });
    assert.equal(merged[0].graves, null);
  });

  it('keeps two end-to-end rows that do not overlap as two rows, also when both are cut off', () => {
    const merged = mergeCropResults([
      { crop: { x: 0, y: 0 }, rows: [row([100, 100, 400, 180], { cut_off: true })] },
      { crop: { x: 0, y: 0 }, rows: [row([420, 100, 700, 180], { cut_off: true })] },
    ]);
    assert.equal(merged.length, 2);
  });

  it('keeps 80 px rows overlapping by 10 px apart, also when both are cut off', () => {
    const merged = mergeCropResults([
      { crop: { x: 0, y: 0 }, rows: [row([100, 100, 400, 180], { cut_off: true })] },
      { crop: { x: 0, y: 0 }, rows: [row([100, 170, 400, 250], { cut_off: true })] },
    ]);
    assert.equal(merged.length, 2);
  });

  it('sorts top to bottom, then left to right, with ids r1, r2, ...', () => {
    const merged = mergeCropResults([
      {
        crop: { x: 0, y: 0 },
        rows: [row([500, 300, 700, 340]), row([50, 100, 250, 140]), row([400, 100, 600, 140])],
      },
    ]);
    assert.deepEqual(
      merged.map((s) => s.id),
      ['r1', 'r2', 'r3'],
    );
    assert.deepEqual(
      merged.map((s) => s.rect.x0),
      [50, 400, 500],
    );
  });

  it('returns no suggestions for no rows', () => {
    assert.deepEqual(mergeCropResults([{ crop: { x: 0, y: 0 }, rows: [] }]), []);
  });
});

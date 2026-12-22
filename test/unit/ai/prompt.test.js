import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  answerSchema,
  checkRows,
  isConvex,
  JSON_SCHEMA,
  MAX_ROWS_PER_CROP,
  PROMPT_VERSION,
  SHARED_RULES,
  SYSTEM,
  thicknessOf,
  userText,
} from '../../../src/server/ai/prompt.js';

/** A row whose corners are a rectangle from (x0,y0) to (x1,y1). */
const boxCorners = (x0, y0, x1, y1) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];
/** A row of length `length` leaning `deg` degrees, `thick` pixels thick, from (x, y). */
function leaning(x, y, length, thick, deg) {
  const t = (deg * Math.PI) / 180;
  const ux = Math.cos(t);
  const uy = Math.sin(t);
  const vx = -uy;
  const vy = ux;
  const at = (a, b) => [x + a * ux + b * vx, y + a * uy + b * vy];
  return [at(0, 0), at(length, 0), at(length, thick), at(0, thick)];
}
const row = (overrides = {}) => ({
  corners: boxCorners(100, 100, 400, 140),
  graves: 10,
  label: 'II 12',
  number_low: 1,
  number_high: 10,
  first_grave: 'left',
  certainty: 'high',
  cut_off: false,
  ...overrides,
});
const check = (rows, size = { width: 1000, height: 800 }) =>
  checkRows(answerSchema.parse({ rows }), size);

describe('prompt', () => {
  it('has a version, a system prompt and a per-crop text', () => {
    assert.equal(PROMPT_VERSION, 2);
    assert.match(SYSTEM, /Do not copy any person's name/);
    assert.equal(userText({ width: 1400, height: 900 }).includes('1400 x 900'), true);
  });

  it('asks for four corners, never a box or an angle', () => {
    assert.match(SHARED_RULES, /corners: four points/);
    assert.doesNotMatch(SHARED_RULES, /angle_deg|box:/);
  });

  it('declares every field as required, with no additional properties', () => {
    const item = JSON_SCHEMA.properties.rows.items;
    assert.equal(item.additionalProperties, false);
    assert.deepEqual([...item.required].sort(), Object.keys(item.properties).sort());
    assert.equal(JSON_SCHEMA.additionalProperties, false);
    assert.deepEqual(item.properties.corners.items, { type: 'array', items: { type: 'number' } });
  });

  it('keeps a valid row, rounds its corners to one decimal and keeps their order', () => {
    const result = check([row({ corners: boxCorners(100.44, 100.66, 400, 140) })]);
    assert.deepEqual(result.dropped, []);
    assert.deepEqual(result.rows[0].corners, [
      [100.4, 100.7],
      [400, 100.7],
      [400, 140],
      [100.4, 140],
    ]);
    assert.equal(result.rows[0].label, 'II 12');
  });

  it('accepts a leaning row and any starting corner', () => {
    const corners = leaning(120, 400, 700, 60, 8);
    const rotated = [corners[2], corners[3], corners[0], corners[1]];
    const result = check([row({ corners: rotated })], { width: 1000, height: 800 });
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].corners.length, 4);
  });

  it('drops a corner more than 5 px outside the crop, and clamps one within 5 px', () => {
    const far = check([row({ corners: boxCorners(-6, 100, 400, 140) })]);
    assert.equal(far.rows.length, 0);
    assert.deepEqual(far.dropped, [{ row: 0, reason: 'outside_image' }]);
    const near = check([row({ corners: boxCorners(-5, 100, 1004, 140) })]);
    assert.deepEqual(near.rows[0].corners[0], [0, 100]);
    assert.deepEqual(near.rows[0].corners[1], [1000, 100]);
  });

  it('sorts a bow-tie into a simple quad', () => {
    const bow = [
      [100, 100],
      [400, 140],
      [400, 100],
      [100, 140],
    ];
    const result = check([row({ corners: bow })]);
    assert.equal(result.rows.length, 1);
    assert.equal(isConvex(result.rows[0].corners), true);
  });

  it('drops a dart (non-convex) and a degenerate quad, each with a reason', () => {
    const dart = [
      [100, 100],
      [400, 100],
      [120, 120],
      [100, 140],
    ];
    assert.deepEqual(check([row({ corners: dart })]).dropped, [{ row: 0, reason: 'not_convex' }]);
    const flat = [
      [100, 100],
      [200, 100],
      [300, 100],
      [400, 100],
    ];
    assert.deepEqual(check([row({ corners: flat })]).dropped, [{ row: 0, reason: 'not_a_quad' }]);
  });

  it('drops a row thinner than 8 px, whatever its tilt', () => {
    assert.deepEqual(check([row({ corners: leaning(100, 100, 300, 7, 0) })]).dropped, [
      { row: 0, reason: 'too_thin' },
    ]);
    assert.deepEqual(check([row({ corners: leaning(100, 100, 300, 7, 28) })]).dropped, [
      { row: 0, reason: 'too_thin' },
    ]);
    assert.equal(check([row({ corners: leaning(100, 100, 300, 9, 40) })]).rows.length, 1);
  });

  it('measures thickness as the thinner of the short sides and the distance between the long sides', () => {
    const q = leaning(0, 0, 300, 20, 33);
    assert.ok(Math.abs(thicknessOf(q) - 20) < 1e-9);
  });

  it('drops a count outside 1..200 with a reason', () => {
    assert.deepEqual(check([row({ graves: 0 })]).dropped, [{ row: 0, reason: 'count_invalid' }]);
    assert.deepEqual(check([row({ graves: 201 })]).dropped, [{ row: 0, reason: 'count_invalid' }]);
    assert.deepEqual(check([row({ graves: 2.5 })]).dropped, [{ row: 0, reason: 'count_invalid' }]);
  });

  it('reports the index of each dropped row in the answer', () => {
    const result = check([row(), row({ graves: 0 }), row()]);
    assert.equal(result.rows.length, 2);
    assert.deepEqual(result.dropped, [{ row: 1, reason: 'count_invalid' }]);
  });

  it('turns a label that does not look like a row number into null', () => {
    assert.equal(check([row({ label: 'Rivi 12' })]).rows[0].label, null);
    assert.equal(check([row({ label: 'Jane Doe' })]).rows[0].label, null);
    assert.equal(check([row({ label: 'A12' })]).rows[0].label, 'A12');
    assert.equal(check([row({ label: '' })]).rows[0].label, null);
  });

  it('keeps at most 200 rows per crop', () => {
    const rows = Array.from({ length: MAX_ROWS_PER_CROP + 5 }, (_, i) =>
      row({ corners: boxCorners(0, i * 3, 300, i * 3 + 20) }),
    );
    const result = check(rows, { width: 1000, height: 1000 });
    assert.equal(result.rows.length, MAX_ROWS_PER_CROP);
    assert.equal(result.dropped.length, 5);
    assert.equal(result.dropped[0].reason, 'too_many');
  });

  it('rejects an answer that does not match the shape', () => {
    assert.equal(answerSchema.safeParse({ rows: [{ corners: [[1, 2]] }] }).success, false);
    assert.equal(answerSchema.safeParse({ rows: [{ box: [1, 2, 3, 4] }] }).success, false);
    assert.equal(answerSchema.safeParse({}).success, false);
  });
});

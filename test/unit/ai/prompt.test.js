import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  answerSchema,
  checkRows,
  JSON_SCHEMA,
  MAX_ROWS_PER_CROP,
  PROMPT_VERSION,
  SYSTEM,
  userText,
} from '../../../src/server/ai/prompt.js';

const row = (overrides = {}) => ({
  box: [100, 100, 400, 140],
  angle_deg: 0,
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
    assert.equal(PROMPT_VERSION, 1);
    assert.match(SYSTEM, /Do not copy any person's name/);
    assert.equal(userText({ width: 1400, height: 900 }).includes('1400 x 900'), true);
  });

  it('declares every field as required, with no additional properties', () => {
    const item = JSON_SCHEMA.properties.rows.items;
    assert.equal(item.additionalProperties, false);
    assert.deepEqual([...item.required].sort(), Object.keys(item.properties).sort());
    assert.equal(JSON_SCHEMA.additionalProperties, false);
  });

  it('keeps a valid row and rounds its box', () => {
    const result = check([row({ box: [100.4, 100.6, 400, 140] })]);
    assert.equal(result.dropped, 0);
    assert.deepEqual(result.rows[0].box, [100, 101, 400, 140]);
    assert.equal(result.rows[0].label, 'II 12');
  });

  it('drops a box more than 5 px outside the crop, and clamps one within 5 px', () => {
    const far = check([row({ box: [-6, 100, 400, 140] })]);
    assert.equal(far.rows.length, 0);
    assert.equal(far.dropped, 1);
    const near = check([row({ box: [-5, 100, 1004, 140] })]);
    assert.deepEqual(near.rows[0].box, [0, 100, 1000, 140]);
  });

  it('drops a row under 8 px on a side or with a count outside 1..200', () => {
    assert.equal(check([row({ box: [100, 100, 107, 140] })]).dropped, 1);
    assert.equal(check([row({ graves: 0 })]).dropped, 1);
    assert.equal(check([row({ graves: 201 })]).dropped, 1);
    assert.equal(check([row({ graves: 2.5 })]).dropped, 1);
  });

  it('turns a label that does not look like a row number into null', () => {
    assert.equal(check([row({ label: 'Rivi 12' })]).rows[0].label, null);
    assert.equal(check([row({ label: 'Jane Doe' })]).rows[0].label, null);
    assert.equal(check([row({ label: 'A12' })]).rows[0].label, 'A12');
    assert.equal(check([row({ label: '' })]).rows[0].label, null);
  });

  it('wraps an angle into -90..90', () => {
    assert.equal(check([row({ angle_deg: 170 })]).rows[0].angle_deg, -10);
    assert.equal(check([row({ angle_deg: 90 })]).rows[0].angle_deg, -90, 'vertical either way');
  });

  it('keeps at most 200 rows per crop', () => {
    const rows = Array.from({ length: MAX_ROWS_PER_CROP + 5 }, (_, i) =>
      row({ box: [0, i * 3, 300, i * 3 + 20] }),
    );
    const result = check(rows, { width: 1000, height: 1000 });
    assert.equal(result.rows.length, MAX_ROWS_PER_CROP);
    assert.equal(result.dropped, 5);
  });

  it('rejects an answer that does not match the shape', () => {
    assert.equal(answerSchema.safeParse({ rows: [{ box: [1, 2, 3] }] }).success, false);
    assert.equal(answerSchema.safeParse({}).success, false);
  });
});

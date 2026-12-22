import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../../src/shared/svg/index.js';
import { repairDocument } from '../../../src/shared/svg/repair.js';

// Repairs one row polygon and returns what the row looks like afterwards.
function repairRow(points, data) {
  const pts = points.map((p) => `${p.x},${p.y}`).join(' ');
  const attrs = Object.entries(data)
    .map(([k, v]) => `${k}="${v}"`)
    .join(' ');
  const doc = parse(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1"><g data-layer="lines" data-name="Lines"><polygon id="l-1-1-single" data-kind="line" data-section="1" data-line="1" data-side="single" ${attrs} points="${pts}"/></g></svg>`,
  );
  repairDocument(doc);
  const el = doc.getElementsByTagName('polygon')[0];
  return {
    start: el.getAttribute('data-start'),
    end: el.getAttribute('data-end'),
    entry: el.getAttribute('data-entry-edge'),
    headstone: el.getAttribute('data-headstone-edge'),
    widths: el.getAttribute('data-grave-widths'),
    ends: el.getAttribute('data-ends'),
  };
}

const P = (text) =>
  text
    .trim()
    .split(/\s+/)
    .map((t) => {
      const [x, y] = t.split(',');
      return { x: Number(x), y: Number(y) };
    });

const R = P('0,0 10,0 10,1 0,1');
const T28 = P('10,3 10,6 0,6 0,3 0,0 10,0');
const ROTATED_R = P('10,1 0,1 0,0 10,0');

test('a correct six-point row stored 0/2/0/2 is not changed (abs cosine)', () => {
  const r = repairRow(T28, {
    'data-start': '0',
    'data-end': '2',
    'data-entry-edge': '0',
    'data-headstone-edge': '2',
  });
  assert.equal(r.start, '0');
  assert.equal(r.end, '2');
  assert.equal(r.ends, null);
});

test('R with 1/1 is repaired to 3/1 and its widths stay as they are', () => {
  const r = repairRow(R, { 'data-start': '1', 'data-end': '1', 'data-grave-widths': '1,2,3' });
  assert.equal(`${r.start}/${r.end}`, '3/1');
  assert.equal(r.widths, '1,2,3');
});

test('R stored 0/2/0/2 is repaired to 3/1, and its widths stay (the start is the measured edge)', () => {
  const r = repairRow(R, {
    'data-start': '0',
    'data-end': '2',
    'data-entry-edge': '0',
    'data-headstone-edge': '2',
    'data-grave-widths': '1,2,3',
  });
  assert.equal(`${r.start}/${r.end}`, '3/1');
  assert.equal(r.widths, '1,2,3');
});

test('R rotated 180 degrees stored 0/2/0/2 is repaired to 1/3 and its widths turn round', () => {
  const r = repairRow(ROTATED_R, {
    'data-start': '0',
    'data-end': '2',
    'data-entry-edge': '0',
    'data-headstone-edge': '2',
    'data-grave-widths': '1,2,3',
  });
  assert.equal(`${r.start}/${r.end}`, '1/3');
  assert.equal(r.widths, '3,2,1');
});

test('an out-of-range entry and headstone fall back to the row ends', () => {
  const r = repairRow(R, {
    'data-start': '1',
    'data-end': '3',
    'data-entry-edge': '8',
    'data-headstone-edge': '9',
  });
  assert.equal(r.entry, '1');
  assert.equal(r.headstone, '3');
});

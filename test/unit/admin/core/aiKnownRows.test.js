import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parse } from '../../../../src/shared/svg/index.js';
import { knownRowsIn, plainLabel } from '../../../../src/web/admin/core/aiKnownRows.js';

/** A map with one section and rows at the given map points (geo: background at 0,0, scale 1). */
function mapWith(rows) {
  const inner = rows
    .map(
      (r, i) =>
        `<polygon id="l-${i}" data-kind="line" data-section="${r.section}"${
          r.line ? ` data-line="${r.line}"` : ''
        }${r.label ? ` data-line-label="${r.label}"` : ''} points="${r.points}"/>`,
    )
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
    <g data-layer="lines" data-visible-default="true" data-sort="1">${inner}</g></svg>`;
  return parse(svg);
}

const RECT = { x: 100, y: 100, width: 400, height: 200 };
const GEO = { dx: 0, dy: 0, scale: 1 };

describe('known rows of an area', () => {
  it('gives section, label and outline of each row that meets the rectangle', () => {
    const doc = mapWith([
      { section: 'II', label: '12', points: '120,120 300,120 300,140 120,140' },
      { section: 'II', label: '13', points: '600,600 700,600 700,620 600,620' },
    ]);
    assert.deepEqual(knownRowsIn(doc, { rect: RECT, geo: GEO }), [
      {
        section: 'II',
        label: '12',
        outline: [
          [120, 120],
          [300, 120],
          [300, 140],
          [120, 140],
        ],
      },
    ]);
  });

  it('counts a row that only crosses the edge of the rectangle, and not one that touches it', () => {
    const doc = mapWith([
      { section: 'A', label: '1', points: '90,150 110,150 110,160 90,160' },
      { section: 'A', label: '2', points: '80,150 100,150 100,160 80,160' },
    ]);
    const rows = knownRowsIn(doc, { rect: RECT, geo: GEO });
    assert.deepEqual(
      rows.map((r) => r.label),
      ['1'],
      'the second row ends exactly where the rectangle begins',
    );
  });

  it('converts map units to background pixels through the placement and scale', () => {
    const doc = mapWith([{ section: 'A', label: '5', points: '220,320 420,320 420,340 220,340' }]);
    const rows = knownRowsIn(doc, {
      rect: { x: 0, y: 0, width: 1000, height: 1000 },
      geo: { dx: 20, dy: 20, scale: 2 },
    });
    assert.deepEqual(rows[0].outline, [
      [100, 150],
      [200, 150],
      [200, 160],
      [100, 160],
    ]);
  });

  it('keeps the outline of a leaning row, every point, in background pixels', () => {
    const doc = mapWith([{ section: 'A', label: '6', points: '120,120 420,150 420,170 120,140' }]);
    const [row] = knownRowsIn(doc, { rect: RECT, geo: GEO });
    assert.deepEqual(row.outline, [
      [120, 120],
      [420, 150],
      [420, 170],
      [120, 140],
    ]);
  });

  it('spreads at most 24 points of a long outline evenly over the row', () => {
    const many = Array.from({ length: 60 }, (_, i) => `${120 + i * 4},${120 + (i % 2)}`).join(' ');
    const doc = mapWith([{ section: 'A', label: '7', points: many }]);
    const [row] = knownRowsIn(doc, { rect: RECT, geo: GEO });
    assert.equal(row.outline.length, 24);
    assert.deepEqual(row.outline[0], [120, 120]);
  });

  it('leaves out a label that is not a row number, and never a name', () => {
    const doc = mapWith([
      { section: 'A', label: 'Virtanen Matti', points: '120,120 300,120 300,140 120,140' },
    ]);
    const [row] = knownRowsIn(doc, { rect: RECT, geo: GEO });
    assert.equal(row.label, null);
    assert.equal(row.section, 'A');
  });

  it('leaves out a section label that is too long to be a section', () => {
    const doc = mapWith([
      {
        section: 'Kirkon pohjoispuolen suuri ja pitkä osasto',
        label: '3',
        points: '120,120 300,120 300,140 120,140',
      },
    ]);
    const [row] = knownRowsIn(doc, { rect: RECT, geo: GEO });
    assert.equal(row.section, null);
    assert.equal(row.label, '3');
  });

  it('reads the printed label of a row made in the editor, and the row number of an older one', () => {
    // The editor writes data-line always and data-line-label only when there is a label.
    const doc = mapWith([
      { section: 'A', line: '3', label: 'II 7', points: '120,120 300,120 300,140 120,140' },
      { section: 'A', line: '8', points: '120,160 300,160 300,180 120,180' },
    ]);
    const rows = knownRowsIn(doc, { rect: RECT, geo: GEO });
    assert.deepEqual(
      rows.map((r) => [r.section, r.label]),
      [
        ['A', 'II 7'],
        ['A', '8'],
      ],
    );
  });

  it('a printed label that is not a plain label is left out, not replaced by the number', () => {
    const doc = mapWith([
      { section: 'A', line: '4', label: 'Virtanen', points: '120,120 300,120 300,140 120,140' },
    ]);
    const [row] = knownRowsIn(doc, { rect: RECT, geo: GEO });
    assert.equal(row.label, null);
  });

  it('is empty for a map without rows', () => {
    assert.deepEqual(knownRowsIn(mapWith([]), { rect: RECT, geo: GEO }), []);
  });
});

describe('plain row labels', () => {
  it('accepts row numbers and short letter groups with numbers', () => {
    assert.equal(plainLabel('II 1'), 'II 1');
    assert.equal(plainLabel('90'), '90');
    assert.equal(plainLabel('B12a'), 'B12a');
  });

  it('refuses words, empty text and too many digits', () => {
    assert.equal(plainLabel('Matti'), null);
    assert.equal(plainLabel(''), null);
    assert.equal(plainLabel(null), null);
    assert.equal(plainLabel('12345'), null);
  });
});

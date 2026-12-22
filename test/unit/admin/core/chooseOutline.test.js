import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chooseOutline, cornerToleranceBg } from '../../../../src/web/admin/core/aiSuggestions.js';

/** A rectangle of w x h at (x, y), corners in order around it. */
const quad = (x, y, w, h) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];
const shifted = (points, dx, dy) => points.map((p) => ({ x: p.x + dx, y: p.y + dy }));

describe('the tolerance of a corner, in background pixels', () => {
  it('is 6 for thin rows, grows with the thickness, and is 15 at most', () => {
    assert.equal(cornerToleranceBg(10), 6);
    assert.equal(cornerToleranceBg(50), 10);
    assert.equal(cornerToleranceBg(200), 15);
    assert.equal(cornerToleranceBg(1000), 15);
  });
});

describe('which outline a suggested row starts with', () => {
  const rough = quad(100, 100, 400, 50);

  it('keeps the rough quad when the finder has no result', () => {
    const out = chooseOutline({ rough, found: null });
    assert.deepEqual(out.corners, rough);
    assert.equal(out.cornerConfident, false);
  });

  it('keeps the rough quad when the finder is not confident, even if it agrees', () => {
    const out = chooseOutline({
      rough,
      found: { corners: shifted(rough, 1, 1), confident: false },
    });
    assert.deepEqual(out.corners, rough);
    assert.equal(out.cornerConfident, false);
  });

  it('uses the finder corners when confident and every corner is within the tolerance', () => {
    const found = [
      { x: 103, y: 98 },
      { x: 497, y: 101 },
      { x: 499, y: 152 },
      { x: 101, y: 149 },
    ];
    const out = chooseOutline({ rough, found: { corners: found, confident: true } });
    assert.deepEqual(out.corners, found);
    assert.equal(out.cornerConfident, true);
  });

  it('keeps the rough quad when one corner is outside the tolerance', () => {
    // 50 px thick: the tolerance is 10 px. One corner is 12 px away.
    const found = [
      { x: 100, y: 100 },
      { x: 500, y: 100 },
      { x: 500, y: 150 },
      { x: 88, y: 150 },
    ];
    const out = chooseOutline({ rough, found: { corners: found, confident: true } });
    assert.deepEqual(out.corners, rough);
    assert.equal(out.cornerConfident, false);
  });

  it('accepts a corner exactly at the tolerance and refuses one beyond it', () => {
    const at = [
      { x: 110, y: 100 },
      { x: 500, y: 100 },
      { x: 500, y: 150 },
      { x: 100, y: 150 },
    ];
    assert.equal(
      chooseOutline({ rough, found: { corners: at, confident: true } }).cornerConfident,
      true,
    );
    const beyond = [{ x: 110.5, y: 100 }, ...at.slice(1)];
    assert.equal(
      chooseOutline({ rough, found: { corners: beyond, confident: true } }).cornerConfident,
      false,
    );
  });

  it('matches the finder corners to the rough corners in any cyclic start', () => {
    const found = [rough[1], rough[2], rough[3], rough[0]].map((p) => ({ x: p.x + 2, y: p.y }));
    const out = chooseOutline({ rough, found: { corners: found, confident: true } });
    assert.equal(out.cornerConfident, true);
    assert.deepEqual(out.corners, found);
  });

  it('measures the tolerance in background pixels, so the same corner passes at a larger scale', () => {
    // The row is 50 map units thick. At scale 1 that is 50 px: tolerance 10 units. At scale 2
    // it is 25 px: tolerance 6 px, which is 12 units. A corner 11 units off passes only at scale 2.
    const found = [
      { x: 111, y: 100 },
      { x: 500, y: 100 },
      { x: 500, y: 150 },
      { x: 100, y: 150 },
    ];
    assert.equal(
      chooseOutline({ rough, found: { corners: found, confident: true }, scale: 2 })
        .cornerConfident,
      true,
    );
    assert.equal(
      chooseOutline({ rough, found: { corners: found, confident: true }, scale: 1 })
        .cornerConfident,
      false,
    );
  });

  it('returns copies, so later edits do not change the rough quad or the found corners', () => {
    const found = shifted(rough, 1, 0);
    const out = chooseOutline({ rough, found: { corners: found, confident: true } });
    out.corners[0].x = -999;
    assert.equal(found[0].x, 101);
    const none = chooseOutline({ rough, found: null });
    none.corners[0].x = -999;
    assert.equal(rough[0].x, 100);
  });
});

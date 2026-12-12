import test from 'node:test';
import assert from 'node:assert/strict';
import { detectRoadFromPatch } from '../../src/web/admin/core/backgroundInk.js';

test('road detector proposes a segment and variable-width profile from a road patch', () => {
  const w = 80;
  const h = 80;
  const gray = new Uint8Array(w * h);
  gray.fill(230);
  for (let y = 28; y <= 52; y++) {
    for (let x = 10; x <= 70; x++) gray[y * w + x] = 160;
  }
  const result = detectRoadFromPatch(gray, w, h, 40, 40);
  assert.ok(result);
  assert.equal(result.points.length, 2);
  assert.equal(result.profile.length, 2);
  assert.ok(result.confidence >= 0.2);
  assert.ok(result.left > 0 && result.right > 0);
});

test('road detector rejects a tiny or ambiguous patch', () => {
  const w = 40;
  const h = 40;
  const gray = new Uint8Array(w * h);
  gray.fill(230);
  gray[20 * w + 20] = 180;
  assert.equal(detectRoadFromPatch(gray, w, h, 20, 20), null);
});

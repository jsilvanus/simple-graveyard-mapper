import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectRowBlockFromPatch,
  findNearestInkSnap,
} from '../../../../src/web/admin/core/backgroundInk.js';

function makePatch(w, h, fill = 250) {
  return new Uint8Array(w * h).fill(fill);
}

function drawRect(gray, w, h, x1, y1, x2, y2, thickness = 2, val = 20) {
  for (let y = Math.max(0, y1); y <= Math.min(h - 1, y2); y++) {
    for (let x = Math.max(0, x1); x <= Math.min(w - 1, x2); x++) {
      if (
        x - x1 < thickness ||
        x2 - x < thickness ||
        y - y1 < thickness ||
        y2 - y < thickness
      ) {
        gray[y * w + x] = val;
      }
    }
  }
}

test('findNearestInkSnap prefers corner intersection over straight edge', () => {
  const w = 60;
  const h = 60;
  const g = makePatch(w, h);
  // Draw an L-corner at (30, 30)
  for (let x = 20; x <= 45; x++) g[30 * w + x] = 15;
  for (let y = 20; y <= 45; y++) g[y * w + 30] = 15;

  // Query near (33, 28): straight edge is at (33, 30) dist=2, corner is at (30, 30) dist=3.6
  const snap = findNearestInkSnap(g, w, h, 33, 28, { maxRadiusPx: 10 });
  assert.ok(snap);
  assert.equal(snap.x, 30);
  assert.equal(snap.y, 30);
  assert.equal(snap.kind, 'ink');
});

test('findNearestInkSnap returns null when no ink is within radius', () => {
  const g = makePatch(50, 50);
  assert.equal(findNearestInkSnap(g, 50, 50, 25, 25, { maxRadiusPx: 8 }), null);
});

test('detectRowBlockFromPatch detects a single row and counts graves', () => {
  const w = 320;
  const h = 140;
  const g = makePatch(w, h);
  // 6 graves, each 30x40, starting at x=40, y=50
  for (let i = 0; i < 6; i++) {
    drawRect(g, w, h, 40 + i * 30, 50, 40 + (i + 1) * 30, 90, 2, 20);
  }
  const res = detectRowBlockFromPatch(g, w, h, 85, 70);
  assert.ok(res);
  assert.equal(res.isPair, false);
  assert.equal(res.graveCount, 6);
  assert.equal(res.corners.length, 4);
  const xs = res.corners.map((c) => c.x);
  const ys = res.corners.map((c) => c.y);
  assert.ok(Math.min(...xs) <= 42 && Math.min(...xs) >= 37);
  assert.ok(Math.max(...xs) >= 218 && Math.max(...xs) <= 223);
  assert.ok(Math.min(...ys) <= 52 && Math.min(...ys) >= 47);
  assert.ok(Math.max(...ys) >= 88 && Math.max(...ys) <= 93);
});

test('detectRowBlockFromPatch detects a split pair of two adjacent rows', () => {
  const w = 320;
  const h = 180;
  const g = makePatch(w, h);
  // 2 rows x 5 graves, each 35x35
  for (let r = 0; r < 2; r++) {
    for (let i = 0; i < 5; i++) {
      drawRect(g, w, h, 50 + i * 35, 45 + r * 35, 50 + (i + 1) * 35, 45 + (r + 1) * 35, 2, 20);
    }
  }
  const res = detectRowBlockFromPatch(g, w, h, 100, 62);
  assert.ok(res);
  assert.equal(res.isPair, true);
  assert.equal(res.graveCount, 5);
  const ys = res.corners.map((c) => c.y);
  assert.ok(Math.min(...ys) <= 47);
  assert.ok(Math.max(...ys) >= 113);
});

test('detectRowBlockFromPatch returns null on open background margin', () => {
  const g = makePatch(120, 120);
  assert.equal(detectRowBlockFromPatch(g, 120, 120, 60, 60), null);
});

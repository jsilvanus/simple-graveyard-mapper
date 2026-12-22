import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countCells, findRowCorners } from '../../../../src/web/admin/core/cornerFinder.js';

/** Grey image with one slanted grave row: outline, dividers, a blob, and a neighbour row. */
function makeRow({
  width = 500,
  height = 300,
  cx = 250,
  cy = 150,
  L = 360,
  H = 40,
  angleDeg = 0,
  cells = 12,
  gap = 30,
  below = false,
  openEnd = false,
}) {
  const data = new Uint8Array(width * height);
  for (let i = 0; i < data.length; i++) data[i] = 248 + (((i * 2654435761) >>> 0) % 6);
  const a = (angleDeg * Math.PI) / 180;
  const u = { x: Math.cos(a), y: Math.sin(a) };
  const v = { x: -Math.sin(a), y: Math.cos(a) };
  const to = (X, Y) => ({ x: cx + X * u.x + Y * v.x, y: cy + X * u.y + Y * v.y });
  const paint = (px, py, val) => {
    const x = Math.round(px);
    const y = Math.round(py);
    if (x >= 0 && y >= 0 && x < width && y < height) data[y * width + x] = val;
  };
  const drawRow = (Yc, val) => {
    // outline: top, bottom, left, right
    for (let X = -L / 2; X <= L / 2; X += 0.25) {
      for (const dy of [-H / 2, H / 2]) {
        const p = to(X, Yc + dy);
        for (let t = -1; t <= 1; t += 0.5) paint(p.x + t * v.x, p.y + t * v.y, val);
      }
    }
    for (let Y = Yc - H / 2; Y <= Yc + H / 2; Y += 0.25) {
      for (const dx of openEnd ? [-L / 2] : [-L / 2, L / 2]) {
        const p = to(dx, Y);
        for (let t = -1; t <= 1; t += 0.5) paint(p.x + t * u.x, p.y + t * u.y, val);
      }
    }
    // dividers
    for (let k = 1; k < cells; k++) {
      const X = -L / 2 + (k * L) / cells;
      for (let Y = Yc - H / 2; Y <= Yc + H / 2; Y += 0.25) {
        const p = to(X, Y);
        paint(p.x, p.y, val - 10);
        paint(p.x + u.x, p.y + u.y, val - 10);
      }
    }
    // a blob (a tree symbol) inside cell 4
    const bx = -L / 2 + (3.5 * L) / cells;
    for (let dx = -4; dx <= 4; dx += 0.5) {
      for (let dy = -4; dy <= 4; dy += 0.5) {
        if (dx * dx + dy * dy <= 16) {
          const p = to(bx + dx, Yc + dy);
          paint(p.x, p.y, val - 20);
        }
      }
    }
  };
  drawRow(0, 40);
  drawRow(-(H + gap), 40); // neighbour row above
  if (below) drawRow(H, 40); // a second row back to back, sharing the long line
  const quad = (X, Y0, Y1) => [to(-L / 2, Y0), to(X, Y0), to(X, Y1), to(-L / 2, Y1)];
  return {
    image: { data, width, height },
    corners: quad(L / 2, -H / 2, H / 2),
    /** The outline of the first `n` graves, and of both rows back to back. */
    part: (n) => quad(-L / 2 + (n * L) / cells, -H / 2, H / 2),
    both: quad(L / 2, -H / 2, (3 * H) / 2),
  };
}

/** Rough rectangle: the axis-aligned box of the true corners, grown and jittered. */
function roughBox(corners, grow, seed) {
  let s = seed;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return (s / 2147483647) * 2 - 1;
  };
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  const x0 = Math.min(...xs) - grow + 4 * rnd();
  const x1 = Math.max(...xs) + grow + 4 * rnd();
  const y0 = Math.min(...ys) - grow + 4 * rnd();
  const y1 = Math.max(...ys) + grow + 4 * rnd();
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

const maxError = (found, truth) =>
  Math.max(...found.map((p, i) => Math.hypot(p.x - truth[i].x, p.y - truth[i].y)));

for (const angleDeg of [0, 6, -11]) {
  test(`corner finder: slanted row at ${angleDeg} degrees, rough box grown by 10 px`, () => {
    const { image, corners } = makeRow({ angleDeg });
    const rough = roughBox(corners, 10, 7 + angleDeg);
    const result = findRowCorners(image, rough);
    assert.ok(result.corners, result.reason);
    const err = maxError(result.corners, corners);
    assert.ok(err <= 2, `max corner error ${err.toFixed(2)} px`);
    assert.equal(result.confident, true, `confidence ${result.confidence.toFixed(2)}`);
  });
}

test('corner finder: a row leaning 28 degrees', () => {
  const { image, corners } = makeRow({ angleDeg: 28, L: 200, H: 60, cells: 7, gap: 60 });
  const result = findRowCorners(image, roughBox(corners, 8, 3));
  assert.ok(maxError(result.corners, corners) <= 2);
});

test('corner finder: a missing end line, where only the long lines stop', () => {
  const { image, corners } = makeRow({ angleDeg: 1, openEnd: true });
  const err = maxError(findRowCorners(image, roughBox(corners, 9, 5)).corners, corners);
  assert.ok(err <= 4, `max corner error ${err.toFixed(2)} px`);
});

test('corner finder: rows back to back give one row or both, as the box was drawn', () => {
  const { image, corners, both } = makeRow({ below: true });
  const one = findRowCorners(image, roughBox(corners, 9, 11));
  assert.ok(maxError(one.corners, corners) <= 2);
  const two = findRowCorners(image, roughBox(both, 9, 11));
  assert.ok(maxError(two.corners, both) <= 2);
});

test('corner finder: the grave count decides between two possible ends', () => {
  const { image, part } = makeRow({});
  // The box ends in the middle of the tenth grave.
  const [a, , , d] = part(9);
  const right = (part(9)[1].x + part(10)[1].x) / 2 + 9;
  const rough = [
    { x: a.x - 9, y: a.y - 9 },
    { x: right, y: a.y - 9 },
    { x: right, y: d.y + 9 },
    { x: a.x - 9, y: d.y + 9 },
  ];
  assert.equal(findRowCorners(image, rough).confident, false);
  for (const graveCount of [9, 10]) {
    const result = findRowCorners(image, rough, { graveCount });
    assert.ok(maxError(result.corners, part(graveCount)) <= 2, `count ${graveCount}`);
  }
});

test('corner finder: a rough box given as exact', () => {
  const { image, corners } = makeRow({ angleDeg: 6 });
  const rough = corners.map((p, i) => ({ x: p.x + (i % 2 ? 3 : -2), y: p.y + (i < 2 ? 2 : -3) }));
  const result = findRowCorners(image, rough, { loose: 0 });
  assert.ok(maxError(result.corners, corners) <= 2);
  assert.equal(result.confident, true);
});

test('counts graves from the dividers, with one missing and one doubled', () => {
  assert.equal(countCells([30, 60, 120, 124, 150], 0, 180), 6);
  assert.equal(countCells([], 0, 50), 1);
});

test('corner finder: a rough box with no row gives low confidence', () => {
  const { image } = makeRow({});
  const blank = {
    data: new Uint8Array(image.width * image.height).fill(250),
    width: image.width,
    height: image.height,
  };
  const rough = [
    { x: 100, y: 120 },
    { x: 400, y: 120 },
    { x: 400, y: 180 },
    { x: 100, y: 180 },
  ];
  const result = findRowCorners(blank, rough);
  assert.equal(result.confident, false);
});

test('corner finder: rejects a rough shape that is not four points', () => {
  const { image } = makeRow({});
  assert.throws(() => findRowCorners(image, [{ x: 0, y: 0 }]));
});

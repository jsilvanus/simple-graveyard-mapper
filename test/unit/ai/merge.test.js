import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { angleOfQuad, mergeCropResults, thicknessOfQuad } from '../../../src/server/ai/merge.js';

/** A strip of length L and thickness T from (x, y) at tilt deg, in background pixels. */
function strip(x, y, length, thick, deg) {
  const t = (deg * Math.PI) / 180;
  const ux = Math.cos(t);
  const uy = Math.sin(t);
  const at = (a, b) => [x + a * ux - b * uy, y + a * uy + b * ux];
  return [at(0, 0), at(length, 0), at(length, thick), at(0, thick)];
}

/** Crop-relative row for a crop at (cx, cy) seeing background corners. */
function seen(corners, crop, { cut_off = false, certainty = 'high', ...rest } = {}) {
  return {
    corners: corners.map(([x, y]) => [x - crop.x, y - crop.y]),
    graves: 10,
    label: null,
    number_low: null,
    number_high: null,
    first_grave: 'unknown',
    certainty,
    cut_off,
    ...rest,
  };
}

const sight = (crop, rows) => ({ crop, rows });
const near = (a, b, eps = 0.15) => assert.ok(Math.abs(a - b) <= eps, `${a} ~ ${b}`);
/** The same four corners, in any order and either way round. */
const nearCorners = (got, want, eps = 0.15) => {
  for (const [x, y] of got) {
    const hit = want.some(([wx, wy]) => Math.hypot(x - wx, y - wy) <= eps);
    assert.ok(hit, `corner ${x},${y} is not one of ${JSON.stringify(want)}`);
  }
  assert.equal(new Set(got.map(String)).size, 4);
};
/** Axial angle gap: 89 and -89 are 2 degrees apart. */
const axialNear = (a, b, eps) => {
  const d = Math.abs(a - b) % 180;
  near(Math.min(d, 180 - d), 0, eps);
};

describe('quad helpers', () => {
  it('reads the tilt of a quad, folded into -90..90', () => {
    for (const deg of [0, 1, 8, 28, -40, 45, -45, 89, -89]) {
      near(angleOfQuad(strip(0, 0, 400, 60, deg)), deg, 1e-6);
    }
    axialNear(angleOfQuad(strip(0, 0, 400, 60, 90)), 90, 1e-6);
  });

  it('reads the thickness as the thinner of the short side and the long-side distance', () => {
    near(thicknessOfQuad(strip(0, 0, 400, 60, 28)), 60, 1e-6);
    near(thicknessOfQuad(strip(0, 0, 400, 60, -40)), 60, 1e-6);
  });
});

describe('mergeCropResults', () => {
  it('keeps one suggestion for a row seen in two overlapping crops, with its corners', () => {
    const corners = strip(200, 300, 600, 60, 0);
    const merged = mergeCropResults([
      sight({ x: 0, y: 0 }, [seen(corners, { x: 0, y: 0 })]),
      sight({ x: 150, y: 0 }, [seen(corners, { x: 150, y: 0 })]),
    ]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].id, 'r1');
    assert.equal(merged[0].rect, undefined);
    nearCorners(merged[0].corners, corners);
    near(merged[0].angle_deg, 0, 1e-6);
  });

  it('merges one leaning row seen twice, with the lean kept, for every tilt', () => {
    for (const deg of [0, 1, 8, 28, -40, 45, 89, -89, 90]) {
      const corners = strip(150, 300, 500, 60, deg);
      const nudged = corners.map(([x, y], i) => [x + (i === 1 ? 0.4 : 0), y - (i === 2 ? 0.3 : 0)]);
      const merged = mergeCropResults([
        sight({ x: 0, y: 0 }, [seen(corners, { x: 0, y: 0 })]),
        sight({ x: 120, y: 0 }, [seen(nudged, { x: 120, y: 0 })]),
      ]);
      assert.equal(merged.length, 1, `one row at ${deg} degrees`);
      axialNear(merged[0].angle_deg, deg, 0.5);
    }
  });

  it('never merges two parallel neighbours that share a long side, for every tilt', () => {
    for (const deg of [0, 1, 8, 28, -40, 45, 89, -89, 90]) {
      const upper = strip(150, 300, 500, 60, deg);
      const lower = strip(150, 360, 500, 60, deg);
      // Both rows are seen by two crops each.
      const merged = mergeCropResults([
        sight({ x: 0, y: 0 }, [seen(upper, { x: 0, y: 0 }), seen(lower, { x: 0, y: 0 })]),
        sight({ x: 120, y: 0 }, [seen(upper, { x: 120, y: 0 }), seen(lower, { x: 120, y: 0 })]),
      ]);
      assert.equal(merged.length, 2, `two rows at ${deg} degrees`);
    }
  });

  it('keeps neighbours whose long sides are 1.5 degrees off parallel apart', () => {
    const top = strip(100, 100, 400, 60, 0);
    // Bottom side tilted 1.5 degrees more than the top one, and shifted down one thickness.
    const t = (1.5 * Math.PI) / 180;
    const bottom = [
      [100, 160],
      [500, 160 + 400 * Math.tan(t)],
      [500, 160 + 60 + 400 * Math.tan(t)],
      [100, 160 + 60],
    ];
    const merged = mergeCropResults([
      sight({ x: 0, y: 0 }, [seen(top, { x: 0, y: 0 }), seen(bottom, { x: 0, y: 0 })]),
      sight({ x: 60, y: 0 }, [seen(top, { x: 60, y: 0 }), seen(bottom, { x: 60, y: 0 })]),
    ]);
    assert.equal(merged.length, 2);
  });

  it('keeps the sighting that is not cut off', () => {
    const corners = strip(100, 100, 200, 60, 0);
    const merged = mergeCropResults([
      sight({ x: 0, y: 0 }, [seen(corners, { x: 0, y: 0 }, { cut_off: true })]),
      sight({ x: 50, y: 0 }, [seen(corners, { x: 50, y: 0 }, { certainty: 'low' })]),
    ]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].cut_off, false);
    assert.equal(merged[0].certainty, 'low');
  });

  it('keeps the label of the losing sighting when the winner has none', () => {
    const corners = strip(100, 100, 200, 60, 0);
    const merged = mergeCropResults([
      sight({ x: 0, y: 0 }, [seen(corners, { x: 0, y: 0 }, { label: null })]),
      sight({ x: 50, y: 0 }, [seen(corners, { x: 50, y: 0 }, { label: 'XII', certainty: 'low' })]),
    ]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].certainty, 'high');
    assert.equal(merged[0].label, 'XII');
  });

  it('keeps the winner label when both sightings have one', () => {
    const corners = strip(100, 100, 200, 60, 0);
    const merged = mergeCropResults([
      sight({ x: 0, y: 0 }, [seen(corners, { x: 0, y: 0 }, { label: '14A' })]),
      sight({ x: 50, y: 0 }, [seen(corners, { x: 50, y: 0 }, { label: '13', certainty: 'low' })]),
    ]);
    assert.equal(merged[0].label, '14A');
  });

  it('joins two cut-off pieces of a leaning row, keeping each far end as it is', () => {
    for (const deg of [0, 1, 8, 28, -40, 45, 89, -89]) {
      const whole = strip(100, 300, 600, 60, deg);
      const first = strip(100, 300, 350, 60, deg);
      // The second piece: from 250 along to the true end.
      const along = (deg * Math.PI) / 180;
      const piece2 = strip(100 + 250 * Math.cos(along), 300 + 250 * Math.sin(along), 350, 60, deg);
      const merged = mergeCropResults([
        sight({ x: 0, y: 0 }, [
          seen(first, { x: 0, y: 0 }, { cut_off: true, number_low: 3, first_grave: 'left' }),
        ]),
        sight({ x: 200, y: 0 }, [
          seen(piece2, { x: 200, y: 0 }, { cut_off: true, number_high: 9, first_grave: 'right' }),
        ]),
      ]);
      assert.equal(merged.length, 1, `one row at ${deg}`);
      nearCorners(merged[0].corners, whole, 0.2);
      assert.equal(merged[0].graves, null);
      assert.equal(merged[0].cut_off, true);
      assert.equal(merged[0].number_low, 3);
      assert.equal(merged[0].number_high, 9);
      assert.equal(merged[0].first_grave, 'unknown');
    }
  });

  it('joins three cut-off pieces of one leaning row', () => {
    const deg = 28;
    const whole = strip(100, 300, 900, 60, deg);
    const at = (s, len) =>
      strip(
        100 + s * Math.cos((deg * Math.PI) / 180),
        300 + s * Math.sin((deg * Math.PI) / 180),
        len,
        60,
        deg,
      );
    const merged = mergeCropResults([
      sight({ x: 0, y: 0 }, [seen(at(0, 400), { x: 0, y: 0 }, { cut_off: true })]),
      sight({ x: 300, y: 0 }, [seen(at(350, 400), { x: 300, y: 0 }, { cut_off: true })]),
      sight({ x: 600, y: 0 }, [seen(at(500, 400), { x: 600, y: 0 }, { cut_off: true })]),
    ]);
    assert.equal(merged.length, 1);
    nearCorners(merged[0].corners, whole, 0.2);
  });

  it('keeps rows that differ in tilt apart', () => {
    const merged = mergeCropResults([
      sight({ x: 0, y: 0 }, [seen(strip(100, 100, 300, 60, 0), { x: 0, y: 0 })]),
      sight({ x: 0, y: 0 }, [seen(strip(100, 100, 300, 60, 40), { x: 0, y: 0 })]),
    ]);
    assert.equal(merged.length, 2);
  });

  it('sorts top to bottom, then left to right', () => {
    const merged = mergeCropResults([
      sight({ x: 0, y: 0 }, [
        seen(strip(500, 300, 200, 60, 0), { x: 0, y: 0 }),
        seen(strip(100, 300, 200, 60, 0), { x: 0, y: 0 }),
        seen(strip(100, 100, 200, 60, 8), { x: 0, y: 0 }),
      ]),
    ]);
    assert.deepEqual(
      merged.map((m) => m.id),
      ['r1', 'r2', 'r3'],
    );
    assert.ok(merged[0].corners[0][1] < merged[1].corners[0][1]);
    assert.ok(merged[1].corners[0][0] < merged[2].corners[0][0]);
  });
});

describe('mergeCropResults with small images', () => {
  // A row of 40 graves, 1100 px long, seen in three images of 640 px that share 220 px.
  const crops = [
    { x: 0, y: 0 },
    { x: 420, y: 0 },
    { x: 840, y: 0 },
  ];
  const piece = (from, to, deg = 8) => {
    const at = strip(20, 100, 1100, 70, deg);
    const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const [f, t] = [from / 1100, to / 1100];
    return [
      lerp(at[0], at[1], f),
      lerp(at[0], at[1], t),
      lerp(at[3], at[2], t),
      lerp(at[3], at[2], f),
    ];
  };
  const part = (crop, from, to, low, high) =>
    seen(piece(from, to), crop, {
      cut_off: true,
      graves: high - low + 1,
      label: '13',
      number_low: low,
      number_high: high,
    });

  it('joins the three parts into one row with its count', () => {
    const rows = mergeCropResults([
      sight(crops[0], [part(crops[0], 0, 620, 1, 22)]),
      sight(crops[1], [part(crops[1], 401, 1040, 16, 37)]),
      sight(crops[2], [part(crops[2], 820, 1100, 31, 40)]),
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].graves, 40);
    nearCorners(rows[0].corners, piece(0, 1100), 0.6);
  });

  it('joins the outer parts through the middle one, whatever order the images are in', () => {
    const rows = mergeCropResults([
      sight(crops[0], [part(crops[0], 0, 620, 1, 22)]),
      sight(crops[2], [part(crops[2], 820, 1100, 31, 40)]),
      sight(crops[1], [part(crops[1], 401, 1040, 16, 37)]),
    ]);
    assert.equal(rows.length, 1);
  });

  it('leaves the count empty when the numbers do not fit the length', () => {
    const rows = mergeCropResults([
      sight(crops[0], [part(crops[0], 0, 620, 1, 22)]),
      sight(crops[1], [{ ...part(crops[1], 401, 1040, 16, 37), number_high: 190 }]),
    ]);
    assert.equal(rows[0].graves, null);
  });

  it('takes a short piece, wider than long, into the row that holds it', () => {
    const rows = mergeCropResults([
      sight(crops[0], [seen(piece(0, 620), crops[0], { cut_off: true })]),
      sight(crops[1], [seen(piece(560, 615), crops[1], { cut_off: true })]),
    ]);
    assert.equal(rows.length, 1);
  });

  it('keeps two rows that share a long side apart', () => {
    const rows = mergeCropResults([
      sight(crops[0], [seen(strip(20, 100, 500, 70, 0), crops[0])]),
      sight(crops[1], [seen(strip(20, 170, 500, 70, 0), crops[1])]),
    ]);
    assert.equal(rows.length, 2);
  });
});

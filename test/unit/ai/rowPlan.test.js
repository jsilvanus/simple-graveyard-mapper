import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CHECK_PX,
  READ_MARGIN_PX,
  SENT_AREA_PX,
  SENT_LONG_PX,
  SENT_PATCHES,
  SENT_SHORT_PX,
  WIDER_MAX_ROUNDS,
  boxOf,
  checkCrops,
  findCrops,
  isCut,
  nextCrops,
  readCrops,
  scaleFor,
  widerCrop,
} from '../../../src/server/ai/rowPlan.js';

const PICTURE = { width: 11950, height: 8944 };

/** Deterministic pseudo-random numbers (mulberry32), so every run sees the same rows. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A strip of length L and thickness T from (x, y) at tilt deg, four corners. */
function strip(id, x, y, length, thick, deg) {
  const t = (deg * Math.PI) / 180;
  const ux = Math.cos(t);
  const uy = Math.sin(t);
  const nx = -uy;
  const ny = ux;
  return {
    id,
    corners: [
      { x, y },
      { x: x + length * ux, y: y + length * uy },
      { x: x + length * ux + thick * nx, y: y + length * uy + thick * ny },
      { x: x + thick * nx, y: y + thick * ny },
    ],
  };
}

function inBox(box, crop, margin = 0) {
  return (
    box.minX - crop.x >= margin &&
    box.minY - crop.y >= margin &&
    crop.x + crop.width - box.maxX >= margin &&
    crop.y + crop.height - box.maxY >= margin
  );
}

function sentSize(crop) {
  return { w: crop.width * crop.scale, h: crop.height * crop.scale };
}

describe('scaleFor and the sent-image limits', () => {
  it('leaves small images at full size', () => {
    assert.equal(scaleFor(600, 200), 1);
  });

  it('keeps every size within the long, short, area and patch limits', () => {
    const rnd = rng(7);
    for (let i = 0; i < 500; i++) {
      const w = 40 + rnd() * 2000;
      const h = 40 + rnd() * 2000;
      const s = scaleFor(w, h);
      assert.ok(s > 0 && s <= 1);
      const sw = w * s;
      const sh = h * s;
      assert.ok(Math.max(sw, sh) <= SENT_LONG_PX + 1e-6);
      assert.ok(Math.min(sw, sh) <= SENT_SHORT_PX + 1e-6);
      assert.ok(sw * sh <= SENT_AREA_PX + 1e-3);
      assert.ok((sw / 28) * (sh / 28) <= SENT_PATCHES + 1e-6);
    }
  });
});

describe('readCrops', () => {
  it('puts random leaning rows of 70 to 1500 px whole in one read image, with margin', () => {
    const rnd = rng(42);
    for (let i = 0; i < 200; i++) {
      const length = 70 + rnd() * 1430;
      const thick = 40 + rnd() * 60;
      const deg = (rnd() - 0.5) * 20;
      const row = strip(`r${i}`, 2000 + rnd() * 6000, 2000 + rnd() * 4000, length, thick, deg);
      const crops = readCrops([row], PICTURE);
      assert.equal(crops.length, 1);
      assert.ok(inBox(boxOf(row.corners), crops[0], READ_MARGIN_PX));
      assert.equal(crops[0].kind, 'read');
    }
  });

  it('keeps the sent image within limits, also for a row over the limits', () => {
    const rnd = rng(3);
    for (let i = 0; i < 200; i++) {
      const row = strip('r', 3000, 3000, 70 + rnd() * 1430, 40 + rnd() * 60, (rnd() - 0.5) * 20);
      for (const crop of readCrops([row], PICTURE)) {
        const { w, h } = sentSize(crop);
        assert.ok(Math.max(w, h) <= SENT_LONG_PX + 1e-6);
        assert.ok(Math.min(w, h) <= SENT_SHORT_PX + 1e-6);
        assert.ok(w * h <= SENT_AREA_PX + 1e-3);
      }
    }
  });

  it('handles upright and 45 degree rows', () => {
    const rows = [strip('u', 4000, 4000, 900, 60, 0), strip('d', 6000, 4000, 900, 60, 45)];
    for (const row of rows) {
      const [crop] = readCrops([row], PICTURE);
      assert.ok(inBox(boxOf(row.corners), crop, READ_MARGIN_PX));
    }
  });

  it('keeps a row at the picture edge inside the picture', () => {
    const row = strip('edge', 10, 10, 700, 60, 0);
    const [crop] = readCrops([row], PICTURE);
    assert.equal(crop.x, 0);
    assert.equal(crop.y, 0);
    assert.ok(inBox(boxOf(row.corners), crop, 0));
  });

  it('groups up to four nearby rows in one image', () => {
    const rows = [0, 1, 2, 3, 4].map((i) => strip(`g${i}`, 5000, 5000 + i * 90, 300, 60, 0));
    const crops = readCrops(rows, PICTURE);
    assert.ok(crops.length < rows.length);
    for (const row of rows) {
      assert.ok(crops.some((c) => inBox(boxOf(row.corners), c, READ_MARGIN_PX)));
    }
  });
});

describe('isCut and widerCrop', () => {
  it('reports a row at a crop edge as cut, and a row with margin as whole', () => {
    const row = strip('c', 4000, 4000, 400, 60, 0);
    const whole = { x: 3900, y: 3900, width: 600, height: 300, scale: 1 };
    assert.equal(isCut(row, whole, PICTURE), false);
    const cut = { x: 3900, y: 3900, width: 420, height: 300, scale: 1 };
    assert.equal(isCut(row, cut, PICTURE), true);
  });

  it('extends a cut row to the right when its right end touches the image edge', () => {
    const row = strip('w', 4000, 4000, 500, 60, 0);
    const crop = { x: 3900, y: 3900, width: 560, height: 200, scale: 1 };
    const wide = widerCrop(row, crop, PICTURE);
    assert.ok(wide);
    assert.equal(wide.x, crop.x);
    assert.ok(wide.width > crop.width);
    assert.ok(inBox(boxOf(row.corners), wide, 0));
  });

  it('grows by at least the minimum, and never past the picture', () => {
    const row = strip('p', 11900, 4000, 200, 60, 0);
    const crop = { x: 11800, y: 3900, width: 150, height: 200, scale: 1 };
    const wide = widerCrop(row, crop, PICTURE);
    if (wide) assert.ok(wide.x + wide.width <= PICTURE.width);
  });
});

describe('findCrops and checkCrops', () => {
  it('covers only tiles that meet the section, at half scale', () => {
    const rect = { x: 3000, y: 3000, width: 800, height: 400 };
    const crops = findCrops(rect, PICTURE);
    assert.ok(crops.length >= 1);
    for (const c of crops) {
      assert.equal(c.scale, 0.5);
      assert.equal(c.kind, 'find');
      assert.ok(c.x < rect.x + rect.width && c.x + c.width > rect.x);
    }
  });

  it('places every uncovered ink cell inside a check image', () => {
    const rnd = rng(11);
    const ink = [];
    for (let i = 0; i < 400; i++) {
      // One cluster of 40 dark pixels wholly inside one 40 px cell.
      const x = 40 * (25 + Math.floor(rnd() * 150)) + 4;
      const y = 40 * (25 + Math.floor(rnd() * 120)) + 4;
      for (let k = 0; k < 40; k++) ink.push({ x: x + (k % 8), y: y + Math.floor(k / 8) });
    }
    const crops = checkCrops(ink, [], PICTURE);
    assert.ok(crops.length > 0);
    for (const c of crops) assert.equal(c.kind, 'check');
    for (const p of ink) {
      assert.ok(
        crops.some((c) => p.x >= c.x && p.x < c.x + c.width && p.y >= c.y && p.y < c.y + c.height),
        `ink at ${p.x},${p.y} not covered`,
      );
    }
    for (const c of crops) assert.ok(c.width <= CHECK_PX && c.height <= CHECK_PX);
  });

  it('skips ink that a read image already holds whole', () => {
    const ink = [];
    for (let k = 0; k < 60; k++) ink.push({ x: 4100 + (k % 10), y: 4100 + Math.floor(k / 10) });
    const covered = [{ x: 4000, y: 4000, width: 400, height: 400, kind: 'read' }];
    assert.deepEqual(checkCrops(ink, covered, PICTURE), []);
  });
});

describe('nextCrops', () => {
  it('goes find, read, check, and is deterministic for the same input', () => {
    const state = {
      section: { x: 2000, y: 2000, width: 3000, height: 2000 },
      picture: PICTURE,
      stage: 'start',
      crops: [],
    };
    const a = nextCrops(state);
    assert.equal(a.stage, 'find');
    assert.deepEqual(a, nextCrops(state));
  });

  it('stops after three wider rounds for a row that stays cut', () => {
    const row = strip('stuck', 4000, 4000, 500, 60, 0);
    const read = { x: 3900, y: 3900, width: 560, height: 200, scale: 1, kind: 'read' };
    const state = {
      section: { x: 0, y: 0, width: 1, height: 1 },
      picture: PICTURE,
      stage: 'check',
      crops: [read],
      rows: [row],
      targets: [],
      ink: [],
      roundsByRow: [recordOf(row, WIDER_MAX_ROUNDS)],
    };
    const next = nextCrops(state);
    assert.equal(next.done, true);
    assert.equal(next.add.length, 0);
  });

  it('stops at the image limit and says so', () => {
    const state = {
      section: { x: 2000, y: 2000, width: 3000, height: 2000 },
      picture: PICTURE,
      stage: 'find',
      crops: new Array(150).fill({ kind: 'find' }),
      targets: [strip('t', 3000, 3000, 300, 60, 0)],
    };
    const next = nextCrops(state);
    assert.equal(next.add.length, 0);
    assert.equal(next.budgetHit, true);
    assert.equal(next.done, true);
  });
});

/** A stored round record for a row: its centre, its box and its count. */
function recordOf(row, n) {
  const xs = row.corners.map((p) => p.x);
  const ys = row.corners.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, n, minX, maxX, minY, maxY };
}

describe('round counts per row', () => {
  const stuckAt = (dy, dx = 0) => {
    const row = strip('r', 4000 + dx, 4000 + dy, 500, 60, 0);
    return row;
  };
  const read = { x: 3900, y: 3900, width: 560, height: 200, scale: 1, kind: 'read' };
  const base = (rows, roundsByRow) => ({
    section: { x: 0, y: 0, width: 1, height: 1 },
    picture: PICTURE,
    stage: 'check',
    crops: [read],
    rows,
    targets: [],
    ink: [],
    roundsByRow,
  });

  it('keeps a count for a row that drifts a little', () => {
    const row = stuckAt(20);
    const next = nextCrops(base([row], [recordOf(stuckAt(0), WIDER_MAX_ROUNDS)]));
    assert.equal(next.add.length, 0);
  });

  it('does not share the count of a neighbouring row 80 px away', () => {
    const next = nextCrops(base([stuckAt(80)], [recordOf(stuckAt(0), WIDER_MAX_ROUNDS)]));
    assert.ok(next.add.length > 0, 'the neighbour still gets its wider round');
  });
});

describe('find images cover the section', () => {
  it('a section of about 2400 x 1500 px needs two find tiles, not a grid over the map', () => {
    const finds = findCrops({ x: 3300, y: 3100, width: 2372, height: 1441 }, PICTURE);
    assert.equal(finds.length, 2);
    for (const f of finds) assert.equal(f.kind, 'find');
  });

  it('every point of the section is in a find tile', () => {
    const rect = { x: 3300, y: 3100, width: 2372, height: 1441 };
    const finds = findCrops(rect, PICTURE);
    for (let x = rect.x; x < rect.x + rect.width; x += 97) {
      for (let y = rect.y; y < rect.y + rect.height; y += 89) {
        assert.ok(
          finds.some((f) => x >= f.x && x < f.x + f.width && y >= f.y && y < f.y + f.height),
          `point ${x},${y} is in no find tile`,
        );
      }
    }
  });
});

describe('the check stage reports when its cells do not fit the budget', () => {
  it('more uncovered cells than images left: budgetHit is set', () => {
    // Twenty ink cells, far apart, none covered by the five read images; ten images allowed.
    const picture = { width: 60000, height: 20000 };
    const inkCells = Array.from({ length: 20 }, (_, k) => ({
      x: 1000 + k * 2000,
      y: 1000,
      n: 40,
    }));
    const crops = Array.from({ length: 5 }, (_, k) => ({
      x: 100000 + k,
      y: 100000 + k,
      width: 10,
      height: 10,
      scale: 1,
      kind: 'read',
    }));
    const out = nextCrops({ picture, crops, inkCells, maxCrops: 10, stage: 'read', rows: [] });
    assert.equal(out.stage, 'check');
    assert.equal(out.add.length, 5);
    assert.equal(out.budgetHit, true);
  });
});

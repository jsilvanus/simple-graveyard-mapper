import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { advanceStaged, storedRowsOf, stagedSummary } from '../../../src/server/ai/stagedRun.js';
import { findCrops, INK_CELL_PX } from '../../../src/server/ai/rowPlan.js';
import { mergeCropResults } from '../../../src/server/ai/merge.js';
import { checkRows } from '../../../src/server/ai/prompt.js';

const PICTURE = { width: 6000, height: 4000 };
const SECTION = { x: 1000, y: 1000, width: 3000, height: 2000 };

/** Made-up rows in background pixels: [x, y, length, tilt-free thickness 60]. */
const TRUTH = [
  [1100, 1100, 300],
  [1500, 1300, 900],
  [2600, 1500, 1200],
  [1200, 2200, 2400],
  [1800, 2900, 500],
  [3300, 2400, 650],
];

function truthCorners([x, y, len]) {
  return [
    [x, y],
    [x + len, y],
    [x + len, y + 60],
    [x, y + 60],
  ];
}

/** Cells that cover each row, so the check stage sees ink where no read image holds it whole. */
function inkCellsFor() {
  const cells = new Map();
  for (const t of TRUTH) {
    for (
      let cx = Math.floor(t[0] / INK_CELL_PX);
      cx <= Math.floor((t[0] + t[2]) / INK_CELL_PX);
      cx++
    ) {
      for (
        let cy = Math.floor(t[1] / INK_CELL_PX);
        cy <= Math.floor((t[1] + 60) / INK_CELL_PX);
        cy++
      ) {
        cells.set(`${cx},${cy}`, { x: cx * INK_CELL_PX, y: cy * INK_CELL_PX, n: 40 });
      }
    }
  }
  return [...cells.values()];
}

/**
 * A scripted client. It sees only the image (the crop's extent and scale) and answers as an
 * AI would: find images get rough rows, other images get every row it sees, a row cut by the
 * edge marked cut_off. Answers are in image pixels.
 */
function answerImage(crop, stage) {
  const sx = crop.x;
  const sy = crop.y;
  const ex = crop.x + crop.width;
  const ey = crop.y + crop.height;
  const scale = crop.scale ?? 1;
  const rows = [];
  for (const t of TRUTH) {
    const corners = truthCorners(t);
    const xs = corners.map(([x]) => x);
    const ys = corners.map(([, y]) => y);
    const hit =
      Math.max(...xs) > sx && Math.min(...xs) < ex && Math.max(...ys) > sy && Math.min(...ys) < ey;
    if (!hit) continue;
    const whole =
      Math.min(...xs) >= sx &&
      Math.max(...xs) <= ex &&
      Math.min(...ys) >= sy &&
      Math.max(...ys) <= ey;
    const clamped = corners.map(([x, y]) => [
      Math.min(Math.max(x, sx), ex),
      Math.min(Math.max(y, sy), ey),
    ]);
    const used = stage === 'find' ? corners : clamped;
    rows.push({
      corners: used.map(([x, y]) => [(x - sx) * scale, (y - sy) * scale]),
      graves: 10,
      label: null,
      number_low: 1,
      number_high: 10,
      first_grave: 'left',
      certainty: 'high',
      cut_off: stage !== 'find' && !whole,
    });
  }
  return rows;
}

/** Runs the stages with the scripted client; stops after the find batch when `pauseAfterFind`. */
function runScripted({ pauseAfterFind }) {
  let state = {
    plan: {
      stage: 'find',
      batchStart: 0,
      roundsByRow: {},
      picture: PICTURE,
      section: SECTION,
      inkCells: inkCellsFor(),
      maxCrops: 150,
    },
    crops: findCrops(SECTION, PICTURE),
    answers: {},
  };
  let paused = false;
  for (let guard = 0; guard < 400; guard++) {
    const { plan, crops, answers } = state;
    if (plan.stage === 'done') return { ...state, suggestions: null, paused };
    const pending = [];
    for (let i = plan.batchStart; i < crops.length; i++) {
      if (!Object.hasOwn(answers, String(i))) pending.push(i);
    }
    if (pending.length === 0) throw new Error('a batch has no pending image');
    const newAnswers = { ...answers };
    for (const i of pending) {
      // The answer goes through the server's own parser and limits, at the size it was sent.
      const crop = crops[i];
      const scale = crop.scale ?? 1;
      const sent = {
        width: Math.max(1, Math.round(crop.width * scale)),
        height: Math.max(1, Math.round(crop.height * scale)),
      };
      const parsed = checkRows(
        { rows: answerImage(crop, plan.stage).map((r) => ({ ...r, corners: r.corners })) },
        sent,
      );
      newAnswers[String(i)] = storedRowsOf(crop, parsed.rows);
    }
    const result = advanceStaged({ plan, crops, answers: newAnswers });
    state = { plan: result.plan, crops: result.crops, answers: result.answers };
    if (result.finished) return { ...state, suggestions: result.suggestions, paused };
    if (pauseAfterFind && !paused && result.plan.stage !== 'find' && plan.stage === 'find') {
      // Stop here, as if the AI went away: keep only what is stored, then resume from it.
      state = JSON.parse(JSON.stringify(state));
      paused = true;
    }
  }
  throw new Error('the run did not finish');
}

function centreOf(corners) {
  return [
    corners.reduce((s, [x]) => s + x, 0) / corners.length,
    corners.reduce((s, [, y]) => s + y, 0) / corners.length,
  ];
}

function checkRowsWhole(suggestions) {
  assert.equal(
    suggestions.length,
    TRUTH.length,
    `expected ${TRUTH.length} rows, got ${suggestions.length}`,
  );
  for (const t of TRUTH) {
    const [cx, cy] = centreOf(truthCorners(t));
    const found = suggestions.find(({ corners }) => {
      const [sx, sy] = centreOf(corners);
      return Math.abs(sx - cx) < 6 && Math.abs(sy - cy) < 6;
    });
    assert.ok(found, `row at ${t[0]},${t[1]} not found`);
    assert.equal(found.cut_off, false, `row at ${t[0]},${t[1]} came in parts`);
    assert.equal(found.parts, undefined);
  }
}

describe('staged run, scripted client', () => {
  it('goes through find, read and check, and every row comes whole', () => {
    const out = runScripted({ pauseAfterFind: false });
    checkRowsWhole(out.suggestions);
    assert.ok(out.crops.length <= 150);
    assert.ok(
      out.crops.some((c) => c.kind === 'read'),
      'the run reached the read stage',
    );
    assert.ok(
      out.crops.some((c) => c.kind === 'find'),
      'the run began with find images',
    );
    // The 2400 px row is the long one. It must come back whole: one row, four corners,
    // not joined from pieces and not flagged as cut.
    const long = TRUTH.find(([, , len]) => len === 2400);
    const [lx, ly] = [long[0], long[1]];
    const got = out.suggestions.filter(({ corners }) => {
      const [cx, cy] = centreOf(corners);
      return Math.abs(cx - (lx + 1200)) < 40 && Math.abs(cy - (ly + 30)) < 40;
    });
    assert.equal(got.length, 1, 'the long row is returned once');
    const xsOf = got[0].corners.map((p) => p.x ?? p[0]);
    assert.ok(Math.abs(Math.min(...xsOf) - lx) < 10, 'its left end is where it is on the picture');
    assert.ok(
      Math.abs(Math.max(...xsOf) - (lx + 2400)) < 10,
      'its right end is where it is on the picture',
    );
    assert.notEqual(got[0].parts, true, 'the long row is not joined from pieces');
    assert.equal(got[0].cut_off ?? false, false, 'the long row is not flagged as cut');
    // And a wider image was made for it, since no single read image can hold it.
    const wider = out.crops.filter((c) => c.kind === 'wider' || c.kind === 'read');
    assert.ok(
      wider.some(
        (c) => c.x <= lx && c.x + c.width >= lx + 2400 && c.y <= ly && c.y + c.height >= ly + 60,
      ),
      'an image holds the whole long row',
    );
  });

  it('stops after the first stage, then continues from what was stored', () => {
    const out = runScripted({ pauseAfterFind: true });
    assert.equal(out.paused, true);
    checkRowsWhole(out.suggestions);
  });

  it('answers each image once: a repeated answer is stored as it was', () => {
    const crops = findCrops(SECTION, PICTURE);
    const plan = {
      stage: 'find',
      batchStart: 0,
      roundsByRow: {},
      picture: PICTURE,
      section: SECTION,
      inkCells: [],
      maxCrops: 150,
    };
    const answers = { 0: [] };
    const first = advanceStaged({ plan, crops, answers });
    const again = advanceStaged({ plan: first.plan, crops: first.crops, answers: first.answers });
    assert.equal(again.crops.length, first.crops.length);
    assert.equal(again.plan.stage, first.plan.stage);
  });
});

describe('storedRowsOf', () => {
  it('divides a scaled answer by the scale and leaves unscaled ones alone', () => {
    const rows = [
      {
        corners: [
          [10, 20],
          [30, 40],
        ],
      },
    ];
    assert.deepEqual(storedRowsOf({ scale: 0.5 }, rows)[0].corners, [
      [20, 40],
      [60, 80],
    ]);
    assert.equal(storedRowsOf({}, rows), rows);
  });
});

// Keep the merge import referenced: whole-row results are built with the same merge the run uses.
void mergeCropResults;

describe('an empty find batch with ink left', () => {
  it('goes on to read and check instead of finishing', () => {
    const crops = findCrops(SECTION, PICTURE);
    const answers = Object.fromEntries(crops.map((_, i) => [String(i), []]));
    // One dark cell inside the section that no read image covers.
    const inkCells = [{ x: 2000, y: 2000, n: 200 }];
    const plan = {
      stage: 'find',
      batchStart: 0,
      picture: PICTURE,
      section: SECTION,
      inkCells,
      maxCrops: 150,
    };
    const result = advanceStaged({ plan, crops, answers });
    assert.equal(result.finished, false);
    assert.notEqual(result.plan.stage, 'done');
    assert.ok(result.crops.length > crops.length, 'a read or check image is added');
  });
});

describe('a run that stops at its image limit', () => {
  it('says it is incomplete and what was not read', () => {
    const plan = {
      stage: 'done',
      batchStart: 0,
      budgetHit: true,
      picture: PICTURE,
      section: SECTION,
    };
    const out = stagedSummary({ plan, crops: [], answers: {}, finished: true });
    assert.equal(out.incomplete, true);
    assert.match(out.next_step, /image limit/);
    assert.match(out.next_step, /not read/);
  });

  it('a finished run that did not hit the limit is complete', () => {
    const plan = {
      stage: 'done',
      batchStart: 0,
      budgetHit: false,
      picture: PICTURE,
      section: SECTION,
    };
    const out = stagedSummary({ plan, crops: [], answers: {}, finished: true });
    assert.equal(out.incomplete, false);
  });
});

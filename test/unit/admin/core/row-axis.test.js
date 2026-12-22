import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../../../src/shared/svg/index.js';
import { createHistory } from '../../../../src/web/admin/core/commands.js';
import { resolve } from '../../../../src/web/admin/core/editOps.js';
import { getGraveLayout } from '../../../../src/web/admin/core/graveOps.js';
import {
  chooseSuggestedRow,
  createSuggestedRowsCommand,
  measureRowPlans,
  measureSuggestedRow,
  reviewSuggestion,
  rowAspect,
  startAtFirstGrave,
  suggestionWidths,
} from '../../../../src/web/admin/core/aiSuggestions.js';
import {
  dividerCandidates,
  rowFrame,
  straightenGray,
} from '../../../../src/web/admin/core/graveRectDetect.js';
import { chooseRowEnds } from '../../../../src/shared/svg/rowEnds.js';

const BASE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
  <g data-layer="sections" data-visible-default="true" data-sort="1">
    <polygon id="s-II" data-kind="section" data-section="II" points="0,0 900,0 900,900 0,900"/>
  </g>
  <g data-layer="lines" data-visible-default="true" data-sort="2"/>
  <g data-layer="graves" data-visible-default="false" data-sort="3"/>
  <g data-layer="buildings" data-visible-default="true" data-sort="4"/>
  <g data-layer="statues" data-visible-default="true" data-sort="5"/>
  <g data-layer="paths" data-visible-default="true" data-sort="6"/>
</svg>`;

const IMG = 500;
const CENTRE = { x: 250, y: 250 };
/** Half-thickness of a drawn line, in pixels. */
const LINE = 1.5;

/**
 * A synthetic grey image of one grave row. The row is `L` long (along its local x) and `D` deep
 * (local y), turned by `angleDeg` about the image centre. Dividers are dark lines across the whole
 * depth at the given local x; the row's own outline is dark too, as on a real map. Returns the
 * image and the row's corners as found (not started, cyclic order from local (0,0)).
 */
function renderRow({ L, D, dividers, angleDeg }) {
  const a = (angleDeg * Math.PI) / 180;
  const u = { x: Math.cos(a), y: Math.sin(a) };
  const v = { x: -u.y, y: u.x };
  const world = (lx, ly) => ({
    x: CENTRE.x + (lx - L / 2) * u.x + (ly - D / 2) * v.x,
    y: CENTRE.y + (lx - L / 2) * u.y + (ly - D / 2) * v.y,
  });
  const gray = new Uint8Array(IMG * IMG).fill(255);
  for (let py = 0; py < IMG; py++) {
    for (let px = 0; px < IMG; px++) {
      const dx = px + 0.5 - CENTRE.x;
      const dy = py + 0.5 - CENTRE.y;
      const lx = dx * u.x + dy * u.y + L / 2;
      const ly = dx * v.x + dy * v.y + D / 2;
      const inside = lx >= -LINE && lx <= L + LINE && ly >= -LINE && ly <= D + LINE;
      if (!inside) continue;
      const onOutline =
        Math.abs(lx) <= LINE ||
        Math.abs(lx - L) <= LINE ||
        Math.abs(ly) <= LINE ||
        Math.abs(ly - D) <= LINE;
      const onDivider = dividers.some((xd) => Math.abs(lx - xd) <= LINE);
      if (onOutline || onDivider) gray[py * IMG + px] = 0;
    }
  }
  const corners = [world(0, 0), world(L, 0), world(L, D), world(0, D)];
  return { img: { gray, w: IMG, h: IMG }, corners, u, L };
}

/** Cumulative fractions of the grave shares: the divider positions between graves. */
function dividersOf(shares, L) {
  const out = [];
  let at = 0;
  for (const s of shares.slice(0, -1)) {
    at += s;
    out.push(at * L);
  }
  return out;
}

/**
 * The editor's rowCandidates on a synthetic image: the same frame, straightening and divider
 * candidates, with the patch origin at the image origin. Counts its calls.
 */
function imageRowCandidates(img) {
  const rc = async (points, axis = null) => {
    rc.calls += 1;
    const frame = rowFrame(points, axis);
    if (!frame) return { reason: 'rowDetectTooSmall' };
    const straight = straightenGray(
      img.gray,
      img.w,
      img.h,
      frame.start,
      frame.u,
      frame.v,
      frame.outW,
      frame.outH,
    );
    const cands = dividerCandidates(straight, frame.outW, frame.outH, {
      left: 0,
      top: 0,
      width: frame.outW,
      height: frame.outH,
    });
    return { frame, cands };
  };
  rc.calls = 0;
  return rc;
}

/**
 * The start the old rule gave a row: the first-grave start, or the shape ends when unknown, then
 * one measurement along them. This is the flow the editor used before the axis was chosen.
 */
async function legacyFlow(base, firstGrave, angleDeg, rc, count) {
  const o = startAtFirstGrave(base, firstGrave, angleDeg);
  const startKnown = o.known;
  const ends = startKnown ? { start: 3, end: 1 } : chooseRowEnds(o.corners);
  const m = await measureSuggestedRow(o.corners, startKnown, rc);
  return {
    corners: o.corners,
    startKnown,
    ends,
    endsManual: startKnown,
    dividerCount: m.dividerCount,
    widths: suggestionWidths(m, count),
  };
}

/** Stores one row the way the editor accepts it, then lays it out from the stored attributes. */
function storeRow(row) {
  const doc = parse(BASE);
  const cmd = createSuggestedRowsCommand(doc, [{ section: 'II', label: '4', ...row }]);
  createHistory().execute(cmd, doc);
  return resolve(doc, cmd.ids[0]);
}

/**
 * The physical divider positions of a laid-out row, measured from its local left end (local x 0),
 * from the graves' polygons only. Sorted, so the direction the widths were stored in does not matter.
 */
function drawnDividers(graves, { u, L }, centre = CENTRE) {
  const localX = (p) => (p.x - centre.x) * u.x + (p.y - centre.y) * u.y + L / 2;
  const spans = graves
    .map((g) => {
      const xs = g.points.map(localX);
      return { min: Math.min(...xs), max: Math.max(...xs) };
    })
    .sort((p, q) => p.min - q.min);
  const lines = [];
  for (let i = 0; i + 1 < spans.length; i++) lines.push((spans[i].max + spans[i + 1].min) / 2);
  return lines;
}

/** Asserts the laid-out row puts its dividers on the drawn ones (within 3 % of the row length). */
function assertOnDrawnDividers(row, count, widths, scene, label) {
  const layout = getGraveLayout(row, count, widths.map(Number));
  assert.equal(layout.graves.length, count, `${label}: graves drawn`);
  const drawn = drawnDividers(layout.graves, scene);
  const truth = dividersOf(scene.shares, scene.L);
  assert.equal(drawn.length, truth.length, `${label}: divider count`);
  drawn.forEach((d, i) => {
    assert.ok(
      Math.abs(d - truth[i]) < 0.03 * scene.L,
      `${label}: divider ${i} at ${d.toFixed(2)}, drawn at ${truth[i].toFixed(2)}`,
    );
  });
}

/**
 * The whole flow of the editor for one row: measure, choose from the count, derive the widths,
 * store and lay out. `typed` and `ai` are the two counts (null when absent).
 */
async function runRow(scene, { firstGrave, angleDeg, ai = null, typed = null, rc }) {
  const base = scene.corners;
  const measured = await measureRowPlans(base, firstGrave, angleDeg, rc);
  const chosen = chooseSuggestedRow(measured, typed ?? ai ?? null);
  const count = typed ?? ai ?? chosen.dividerCount;
  const widths = suggestionWidths(chosen.measured, count);
  const row = storeRow({
    corners: chosen.corners,
    graveCount: count,
    widths,
    startKnown: chosen.startKnown,
    ends: chosen.ends,
    endsManual: chosen.endsManual,
  });
  return { measured, chosen, count, widths, row };
}

const DEEP2 = { L: 100, D: 200, shares: [0.4, 0.6] };
const DEEP3 = { L: 150, D: 200, shares: [0.3, 0.3, 0.4] };
const ANGLES = [0, 30, 90];
/** For each angle: a first grave that fits the row's axis, one that does not, and none. */
const FIRST = {
  0: { fit: 'left', miss: 'top' },
  30: { fit: 'left', miss: 'top' },
  90: { fit: 'top', miss: 'left' },
};

function sceneOf(spec, angleDeg) {
  const L = spec.L;
  const dividers = dividersOf(spec.shares, L);
  const r = renderRow({ L, D: spec.D, dividers, angleDeg });
  return { ...r, shares: spec.shares, L, D: spec.D, angleDeg };
}

for (const [name, spec, count] of [
  ['two uneven graves 100 x 200', DEEP2, 2],
  ['three uneven graves 150 x 200', DEEP3, 3],
]) {
  for (const angleDeg of ANGLES) {
    for (const kind of ['fit', 'miss', 'unknown']) {
      const firstGrave = kind === 'unknown' ? null : FIRST[angleDeg][kind];
      test(`${name} at ${angleDeg} degrees, first grave ${kind}: the axis follows the dividers`, async () => {
        const scene = sceneOf(spec, angleDeg);
        const rc = imageRowCandidates(scene.img);
        const run = await runRow(scene, { firstGrave, angleDeg, ai: count, rc });
        // Both axes are measured: the row is not deep enough to skip the second.
        assert.equal(rc.calls, 2);
        // The long pair of sides (edge 0 of the row as found) is the row's direction, not the ends.
        assert.equal(run.chosen.axis, 0, 'the count picks the axis along the graves');
        assert.equal(run.chosen.dividerCount, count);
        assert.equal(run.count, count);
        assert.equal(run.chosen.startKnown, kind === 'fit');
        assert.equal(run.chosen.endsManual, true);
        assert.equal(Number(run.row.getAttribute('data-grave-count')), count);
        assert.equal(run.row.getAttribute('data-ends'), 'manual');
        assert.equal(run.widths.length, count);
        assertOnDrawnDividers(run.row, count, run.widths, scene, 'stored');
        // The reasons follow the chosen axis' divider count: the count agrees with the AI.
        const review = reviewSuggestion({
          suggestion: {
            graves: count,
            number_low: 1,
            number_high: count,
            first_grave: firstGrave ?? 'unknown',
            certainty: 'high',
            cut_off: false,
            rect: { x0: 0, y0: 0, x1: 1, y1: 1 },
          },
          corners: null,
          cornerConfident: true,
          dividerCount: run.chosen.dividerCount,
          labelTaken: false,
          startKnown: run.chosen.startKnown,
        });
        assert.ok(!review.reasons.includes('count_differs'));
        assert.ok(!review.reasons.includes('count_unread'));
        assert.equal(review.reasons.includes('start_unknown'), kind !== 'fit');
      });
    }
  }
}

test('the old rule (the longer pair as the axis) puts the deep row dividers in the wrong place', async () => {
  // The reference the new choice is checked against: the rule alone, as the editor did before.
  for (const angleDeg of [0, 30]) {
    const scene = sceneOf(DEEP2, angleDeg);
    const rc = imageRowCandidates(scene.img);
    const legacy = await legacyFlow(scene.corners, FIRST[angleDeg].fit, angleDeg, rc, 2);
    const row = storeRow({
      corners: legacy.corners,
      graveCount: 2,
      widths: legacy.widths,
      startKnown: legacy.startKnown,
      ends: legacy.ends,
      endsManual: legacy.endsManual,
    });
    assert.throws(() => assertOnDrawnDividers(row, 2, legacy.widths, scene, 'legacy'), /divider/);
  }
});

test('a typed count changes the axis, and emptying it changes the axis back', async () => {
  const scene = sceneOf(DEEP2, 0);
  const rc = imageRowCandidates(scene.img);
  // The AI gave no count: the rule's own axis (the longer pair, which is across the graves here).
  const measured = await measureRowPlans(scene.corners, 'left', 0, rc);
  assert.equal(rc.calls, 2);
  const today = measured.today;
  assert.notEqual(today, 0, 'the rule picks the deep pair for this row');

  const none = chooseSuggestedRow(measured, null);
  assert.equal(none.axis, today);
  assert.equal(none.startKnown, false, 'no count: the start is unknown');
  assert.equal(none.endsManual, true);

  // The person types 2: the same stored measurements now choose the axis along the graves.
  const typed = chooseSuggestedRow(measured, 2);
  assert.equal(typed.axis, 0);
  assert.equal(typed.dividerCount, 2);
  assert.equal(typed.startKnown, true, 'the first grave fits this axis');
  assertOnDrawnDividers(
    storeRow({
      corners: typed.corners,
      graveCount: 2,
      widths: suggestionWidths(typed.measured, 2),
      startKnown: typed.startKnown,
      ends: typed.ends,
      endsManual: typed.endsManual,
    }),
    2,
    suggestionWidths(typed.measured, 2),
    scene,
    'typed 2',
  );
  assert.equal(rc.calls, 2, 'typing measures nothing again');

  // Emptied again: the rule's axis, and the start is unknown.
  const emptied = chooseSuggestedRow(measured, null);
  assert.equal(emptied.axis, today);
  assert.equal(emptied.startKnown, false);
});

test('a count that matches neither axis keeps the rule axis, and marks the start unknown', async () => {
  const scene = sceneOf(DEEP2, 0);
  const rc = imageRowCandidates(scene.img);
  const measured = await measureRowPlans(scene.corners, 'left', 0, rc);
  const chosen = chooseSuggestedRow(measured, 7);
  assert.equal(chosen.axis, measured.today);
  assert.equal(chosen.startKnown, false);
});

test('a count of 1 keeps the rule axis and its known start', async () => {
  const scene = sceneOf(DEEP2, 0);
  const rc = imageRowCandidates(scene.img);
  const measured = await measureRowPlans(scene.corners, 'left', 0, rc);
  const chosen = chooseSuggestedRow(measured, 1);
  assert.equal(chosen.axis, measured.today);
  assert.equal(chosen.startKnown, measured.plans[measured.today].known);
});

test('a single grave row with a count of 1 is stored exactly as the old rule stored it', async () => {
  const scene = renderRow({ L: 100, D: 80, dividers: [], angleDeg: 0 });
  const full = { ...scene, shares: [1], L: 100, D: 80, angleDeg: 0 };
  for (const firstGrave of ['left', 'top', null]) {
    const rc = imageRowCandidates(full.img);
    const legacy = await legacyFlow(full.corners, firstGrave, 0, rc, 1);
    const rc2 = imageRowCandidates(full.img);
    const run = await runRow(full, { firstGrave, angleDeg: 0, ai: 1, rc: rc2 });
    assert.deepEqual(run.chosen.corners, legacy.corners, `corners for ${firstGrave}`);
    assert.equal(run.chosen.startKnown, legacy.startKnown, `start for ${firstGrave}`);
    assert.deepEqual(run.chosen.ends, legacy.ends, `ends for ${firstGrave}`);
    assert.equal(run.chosen.endsManual, legacy.endsManual, `manual for ${firstGrave}`);
    assert.deepEqual(run.widths, legacy.widths, `widths for ${firstGrave}`);
  }
});

test('a normal long row is not deep: one measurement, the same result as before, known and unknown start', async () => {
  // 400 x 60: the sides across are far shorter than the row, so only the rule's axis is measured.
  const L = 400;
  const D = 60;
  const shares = [0.2, 0.3, 0.5];
  const scene = sceneOf({ L, D, shares }, 0);
  for (const firstGrave of ['left', 'right', 'top', null]) {
    for (const count of [null, 3]) {
      const rc = imageRowCandidates(scene.img);
      const measured = await measureRowPlans(scene.corners, firstGrave, 0, rc);
      assert.equal(measured.dual, false);
      assert.equal(rc.calls, 1, 'one measurement, not two');
      const legacyRc = imageRowCandidates(scene.img);
      const legacy = await legacyFlow(scene.corners, firstGrave, 0, legacyRc, count ?? 3);
      const chosen = chooseSuggestedRow(measured, count);
      assert.deepEqual(chosen.corners, legacy.corners, `corners ${firstGrave} ${count}`);
      assert.equal(chosen.startKnown, legacy.startKnown, `start ${firstGrave} ${count}`);
      assert.deepEqual(chosen.ends, legacy.ends, `ends ${firstGrave} ${count}`);
      assert.equal(chosen.endsManual, legacy.endsManual, `manual ${firstGrave} ${count}`);
      assert.equal(chosen.dividerCount, legacy.dividerCount, `divider ${firstGrave} ${count}`);
      assert.deepEqual(suggestionWidths(chosen.measured, count ?? 3), legacy.widths);
    }
  }
});

test('rowAspect uses the mean lengths of the opposite sides', () => {
  const deep = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 200 },
    { x: 0, y: 200 },
  ];
  const { ratio, longerPair } = rowAspect(deep);
  assert.equal(ratio, 2);
  assert.equal(longerPair, 1);
  const flat = [
    { x: 0, y: 0 },
    { x: 400, y: 0 },
    { x: 400, y: 60 },
    { x: 0, y: 60 },
  ];
  assert.ok(rowAspect(flat).ratio > 2.5);
});

test('startAtFirstGrave with an explicit axis uses that pair, not the longer one', () => {
  const deep = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 200 },
    { x: 0, y: 200 },
  ];
  // Rule: the longer pair (edges 1 and 3, 200 long) is the axis, so a left first grave does not fit.
  assert.equal(startAtFirstGrave(deep, 'left', 0).known, false);
  // Axis 0 (the 100-long pair) is flat, so a left first grave fits it.
  const on0 = startAtFirstGrave(deep, 'left', 0, 0);
  assert.equal(on0.known, true);
});

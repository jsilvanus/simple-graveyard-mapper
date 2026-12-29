import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize } from '../../../../src/shared/svg/index.js';
import { createHistory } from '../../../../src/web/admin/core/commands.js';
import { resolve } from '../../../../src/web/admin/core/editOps.js';
import { getGraveLayout } from '../../../../src/web/admin/core/graveOps.js';
import { walkElements } from '../../../../src/shared/svg/xml.js';
import { createRowCommand } from '../../../../src/web/admin/core/lineOps.js';
import {
  mergeOthersIntoDocument,
  moveOwnNewNumbers,
} from '../../../../src/web/admin/editor/collaborationSync.js';
import {
  createSuggestedRowsCommand,
  markDuplicates,
  markCropDuplicates,
  duplicateLevel,
  tiltOf,
  measureSuggestedRow,
  overlapsExistingRow,
  overlapsSuggestion,
  reviewSuggestion,
  pointsOf,
  quadThickness,
  startAtFirstGrave,
  suggestedRowDirection,
  suggestionWidths,
} from '../../../../src/web/admin/core/aiSuggestions.js';
import { rowFrame } from '../../../../src/web/admin/core/graveRectDetect.js';
import { chooseRowEnds, sideMidpoint } from '../../../../src/shared/svg/rowEnds.js';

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

const bounds = (points) => ({
  x0: Math.min(...points.map((p) => p.x)),
  x1: Math.max(...points.map((p) => p.x)),
  y0: Math.min(...points.map((p) => p.y)),
  y1: Math.max(...points.map((p) => p.y)),
});

/** A rectangle rotated by `deg` around its centre, long side `len`, short side `h`. */
function rotatedRect(cx, cy, len, h, deg) {
  const a = (deg * Math.PI) / 180;
  const u = { x: Math.cos(a), y: Math.sin(a) };
  const v = { x: -u.y, y: u.x };
  const at = (p, q) => ({ x: cx + p * u.x + q * v.x, y: cy + p * u.y + q * v.y });
  return [at(-len / 2, -h / 2), at(len / 2, -h / 2), at(len / 2, h / 2), at(-len / 2, h / 2)];
}

const len = (p, q) => Math.hypot(q.x - p.x, q.y - p.y);

test('pointsOf turns the server pairs into points, in order', () => {
  assert.deepEqual(
    pointsOf([
      [1, 2],
      [3, 4],
      [5, 6],
      [7, 8],
    ]),
    [
      { x: 1, y: 2 },
      { x: 3, y: 4 },
      { x: 5, y: 6 },
      { x: 7, y: 8 },
    ],
  );
});

test('quadThickness is the thinner of the short sides and the distance between the long sides', () => {
  for (const deg of [0, 1, 8, 28, -40, 45, 89, -89]) {
    const quad = rotatedRect(300, 300, 400, 60, deg);
    assert.ok(Math.abs(quadThickness(quad) - 60) < 1e-6, `thickness at ${deg}`);
  }
});

/** A row leaning `deg` with its first grave at `side`: the start corners found by startAtFirstGrave. */
function startSideOf(deg, first) {
  const quad = rotatedRect(400, 400, 500, 60, deg);
  const { corners, known } = startAtFirstGrave(quad, first, deg);
  assert.equal(known, true, `known at ${deg} ${first}`);
  // The start side is edge 3 (corner 3 to corner 0) of the oriented corners.
  return { x: (corners[3].x + corners[0].x) / 2, y: (corners[3].y + corners[0].y) / 2 };
}

test('the start from the first grave is found for every lean, on the right side', () => {
  for (const deg of [-40, -28, -8, -1, 0, 1, 8, 28, 40]) {
    const flat = Math.abs(deg) < 45;
    const sides = flat ? ['left', 'right'] : ['top', 'bottom'];
    for (const first of sides) {
      const start = startSideOf(deg, first);
      // Compared with the row's centre (400, 400): the start side lies on the named side.
      if (first === 'left') assert.ok(start.x < 400, `left at ${deg}`);
      if (first === 'right') assert.ok(start.x > 400, `right at ${deg}`);
      if (first === 'top') assert.ok(start.y < 400, `top at ${deg}`);
      if (first === 'bottom') assert.ok(start.y > 400, `bottom at ${deg}`);
    }
  }
});

/** Grave-row corners for a horizontal row of `n` graves, first grave at the left. */
const flatRow = (x0 = 100, y0 = 100, w = 400, h = 60) => [
  { x: x0, y: y0 },
  { x: x0 + w, y: y0 },
  { x: x0 + w, y: y0 + h },
  { x: x0, y: y0 + h },
];

test('startAtFirstGrave puts the first grave at p0 for a flat row, left and right', () => {
  const rowLeft = startAtFirstGrave(flatRow(), 'left');
  assert.equal(rowLeft.known, true);
  assert.deepEqual(rowLeft.corners[0], { x: 100, y: 100 });
  assert.deepEqual(rowLeft.corners[1], { x: 500, y: 100 });

  const rowRight = startAtFirstGrave(flatRow(), 'right');
  assert.equal(rowRight.known, true);
  assert.deepEqual(rowRight.corners[0], { x: 500, y: 160 });
  assert.deepEqual(rowRight.corners[1], { x: 100, y: 160 });
  // p3 is beside p0.
  assert.deepEqual(rowRight.corners[3], { x: 500, y: 100 });
});

test('startAtFirstGrave: top and bottom for a steep row', () => {
  const steep = [
    { x: 100, y: 100 },
    { x: 160, y: 100 },
    { x: 160, y: 500 },
    { x: 100, y: 500 },
  ];
  // The start side is the top (or bottom) edge; p0 -> p1 runs down (or up) the long sides.
  const top = startAtFirstGrave(steep, 'top', 90);
  assert.equal(top.known, true);
  assert.equal(top.corners[0].y, 100);
  assert.equal(top.corners[1].y, 500);
  assert.equal(top.corners[1].x, top.corners[0].x);
  const bottom = startAtFirstGrave(steep, 'bottom', 90);
  assert.equal(bottom.known, true);
  assert.equal(bottom.corners[0].y, 500);
  assert.equal(bottom.corners[1].y, 100);
  assert.equal(bottom.corners[1].x, bottom.corners[0].x);
});

test('startAtFirstGrave keeps reading order when the side does not fit the row', () => {
  const flat = flatRow();
  assert.deepEqual(startAtFirstGrave(flat, 'top'), { corners: flat, known: false });
  assert.deepEqual(startAtFirstGrave(flat, 'unknown'), { corners: flat, known: false });
  const steep = [
    { x: 100, y: 100 },
    { x: 160, y: 100 },
    { x: 160, y: 500 },
    { x: 100, y: 500 },
  ];
  assert.equal(startAtFirstGrave(steep, 'left', 90).known, false);
  assert.equal(startAtFirstGrave(flat, null).known, false);
});

test('startAtFirstGrave handles a slanted row (6 and -11 degrees) and keeps corner order', () => {
  for (const angle of [6, -11]) {
    const corners = rotatedRect(400, 400, 400, 60, angle);
    const right = startAtFirstGrave(corners, 'right', angle);
    assert.equal(right.known, true);
    // p0 is the end with the larger x, and p0 -> p1 runs along the row.
    const p0 = right.corners[0];
    const p1 = right.corners[1];
    assert.ok(p0.x > p1.x, `angle ${angle}`);
    assert.ok(Math.abs(len(p0, p1) - 400) < 1e-6);
    const left = startAtFirstGrave(corners, 'left', angle);
    assert.ok(left.corners[0].x < left.corners[1].x, `angle ${angle}`);
  }
});

test('createSuggestedRowsCommand: first grave at the left and right with uneven widths', () => {
  for (const side of ['left', 'right']) {
    const doc = parse(BASE);
    const oriented = startAtFirstGrave(flatRow(), side).corners;
    const widths = ['0.5', '1.0', '2.5', '0.1'];
    const history = createHistory();
    const cmd = createSuggestedRowsCommand(doc, [
      { section: 'II', label: '4', corners: oriented, graveCount: 4, widths },
    ]);
    history.execute(cmd, doc);
    const row = resolve(doc, cmd.ids[0]);
    assert.equal(row.getAttribute('data-start'), '3');
    assert.equal(row.getAttribute('data-end'), '1');
    assert.equal(row.getAttribute('data-ends'), 'manual');
    const layout = getGraveLayout(row, 4, widths.map(Number));
    const first = layout.graves.find((g) => g.place === layout.graves[0].place);
    const xs = first.points.map((p) => p.x);
    const centre = (Math.min(...xs) + Math.max(...xs)) / 2;
    if (side === 'left') assert.ok(centre < 100 + 400 / 4, `left centre ${centre}`);
    else assert.ok(centre > 500 - 400 / 4, `right centre ${centre}`);
  }
});

test('createSuggestedRowsCommand: unknown start stores the shape ends and no manual flag', () => {
  const doc = parse(BASE);
  const cmd = createSuggestedRowsCommand(doc, [
    {
      section: 'II',
      label: '9',
      corners: flatRow(),
      graveCount: 3,
      startKnown: false,
    },
  ]);
  createHistory().execute(cmd, doc);
  const row = resolve(doc, cmd.ids[0]);
  assert.equal(row.getAttribute('data-grave-count'), '3');
  assert.equal(row.getAttribute('data-ends'), 'shape');
  assert.equal(row.getAttribute('data-start') === '3', false);
});

test('createSuggestedRowsCommand: undo removes all rows, redo adds the same again', () => {
  const doc = parse(BASE);
  const history = createHistory();
  const cmd = createSuggestedRowsCommand(doc, [
    { section: 'II', label: '1', corners: flatRow(100, 100), graveCount: 2 },
    { section: 'II', label: '2', corners: flatRow(100, 300), graveCount: 2 },
  ]);
  history.execute(cmd, doc);
  const afterDo = serialize(doc);
  assert.ok(resolve(doc, cmd.ids[0]));
  assert.ok(resolve(doc, cmd.ids[1]));
  history.undo(doc);
  assert.equal(resolve(doc, cmd.ids[0]), null);
  assert.equal(resolve(doc, cmd.ids[1]), null);
  history.redo(doc);
  assert.equal(serialize(doc), afterDo);
});

test('createSuggestedRowsCommand: rows in one batch get distinct numbers and ids', () => {
  const doc = parse(BASE);
  const cmd = createSuggestedRowsCommand(doc, [
    { section: 'II', label: '5', corners: flatRow(100, 100) },
    { section: 'II', label: '5', corners: flatRow(100, 300) },
    { section: 'II', label: null, corners: flatRow(100, 500) },
  ]);
  createHistory().execute(cmd, doc);
  assert.equal(new Set(cmd.ids).size, 3);
  const lines = cmd.ids.map((id) => resolve(doc, id).getAttribute('data-line'));
  assert.equal(new Set(lines).size, 3);
  assert.equal(lines[0], '5');
});

test('createSuggestedRowsCommand leaves existing elements byte-identical', () => {
  const doc = parse(BASE);
  const before = serialize(doc);
  const history = createHistory();
  history.execute(
    createSuggestedRowsCommand(doc, [{ section: 'II', label: '7', corners: flatRow() }]),
    doc,
  );
  history.undo(doc);
  assert.equal(serialize(doc), before);
});

test('overlapsExistingRow: a row on top of an existing one, not a slanted neighbour', () => {
  const doc = parse(BASE);
  const existing = [
    { x: 100, y: 100 },
    { x: 500, y: 100 },
    { x: 500, y: 160 },
    { x: 100, y: 160 },
  ];
  createHistory().execute(
    createSuggestedRowsCommand(doc, [{ section: 'II', label: '1', corners: existing }]),
    doc,
  );
  assert.equal(overlapsExistingRow(doc, flatRow(100, 100)), true);
  assert.equal(overlapsExistingRow(doc, flatRow(100, 400)), false);
  // A slanted neighbour that only touches the corner of the existing row is not an overlap.
  const slanted = [
    { x: 500, y: 150 },
    { x: 560, y: 60 },
    { x: 600, y: 70 },
    { x: 540, y: 160 },
  ];
  assert.equal(overlapsExistingRow(doc, slanted), false);
  // Overlap by polygon area: a row that only clips a thin corner stays below 25 %.
  const corner = [
    { x: 495, y: 155 },
    { x: 700, y: 155 },
    { x: 700, y: 400 },
    { x: 495, y: 400 },
  ];
  assert.equal(overlapsExistingRow(doc, corner), false);
});

test('overlapsExistingRow reads curved closed paths too', () => {
  const doc = parse(
    BASE.replace(
      '<g data-layer="lines" data-visible-default="true" data-sort="2"/>',
      '<g data-layer="lines" data-visible-default="true" data-sort="2"><path id="c1" data-kind="line" data-section="II" data-shape-points=\'[{"x":100,"y":100},{"x":500,"y":100},{"x":500,"y":160},{"x":100,"y":160}]\' d="M100 100 L500 100 L500 160 L100 160 Z"/></g>',
    ),
  );
  assert.equal(overlapsExistingRow(doc, flatRow(120, 110)), true);
  assert.equal(overlapsExistingRow(doc, flatRow(100, 500)), false);
});

test('overlapsSuggestion needs more than half of the smaller area', () => {
  assert.equal(overlapsSuggestion(flatRow(100, 100), flatRow(100, 100)), true);
  assert.equal(overlapsSuggestion(flatRow(100, 100), flatRow(100, 300)), false);
  // Shares 40 % of the smaller one: not the same row.
  assert.equal(overlapsSuggestion(flatRow(100, 100, 100, 100), flatRow(160, 100, 100, 100)), false);
});

test('markDuplicates keeps every item, marks a likely pair and counts one probable row', () => {
  const a = { id: 'a', corners: flatRow(100, 100), reasons: ['count_unread'] };
  const b = { id: 'b', corners: flatRow(102, 101), reasons: [] };
  const c = { id: 'c', corners: flatRow(100, 400), reasons: ['cut_off'] };
  const items = [a, b, c];
  const { unique } = markDuplicates(items);
  assert.deepEqual(
    items.map((i) => i.id),
    ['a', 'b', 'c'],
  );
  assert.equal(unique, 2);
  assert.equal(a.dup.level, 'likely');
  assert.deepEqual(a.dup.likely, [b]);
  assert.deepEqual(a.dup.possible, []);
  assert.equal(a.dup.group, b.dup.group);
  assert.equal(c.dup.level, null);
  assert.deepEqual(c.dup.likely, []);
});

test('duplicateLevel: a partial overlap with a similar tilt is possible, a different tilt is not', () => {
  // Shares about a quarter of the smaller one, with the same tilt.
  assert.equal(
    duplicateLevel(flatRow(100, 100, 100, 100), flatRow(175, 100, 100, 100)),
    'possible',
  );
  // The same overlap with a steep tilt difference: not the same row.
  const steep = [
    { x: 175, y: 100 },
    { x: 275, y: 100 },
    { x: 275, y: 140 },
    { x: 175, y: 140 },
  ];
  const tilted = [
    { x: 100, y: 100 },
    { x: 200, y: 160 },
    { x: 200, y: 200 },
    { x: 100, y: 140 },
  ];
  assert.equal(duplicateLevel(tilted, steep), null);
  assert.equal(duplicateLevel(flatRow(100, 100, 100, 100), flatRow(100, 300, 100, 100)), null);
});

test('tiltOf reads the longest side, whatever corner it starts at', () => {
  const flat = flatRow(100, 100);
  assert.equal(Math.round(tiltOf(flat)), 0);
  assert.equal(Math.round(tiltOf([...flat].reverse())), 0);
});

test('reviewSuggestion: an agreeing suggestion has no reasons, whatever its corners', () => {
  const suggestion = {
    graves: 4,
    number_low: 1,
    number_high: 4,
    first_grave: 'left',
    certainty: 'high',
    cut_off: false,
    corners: [
      { x: 100, y: 100 },
      { x: 500, y: 100 },
      { x: 500, y: 160 },
      { x: 100, y: 160 },
    ],
  };
  assert.deepEqual(
    reviewSuggestion({
      suggestion,
      corners: flatRow(),
      dividerCount: 4,
      labelTaken: false,
    }),
    { count: 4, reasons: [] },
  );
});

test('reviewSuggestion gives each reason in turn', () => {
  const suggestion = {
    graves: 5,
    number_low: 1,
    number_high: 4,
    first_grave: 'unknown',
    certainty: 'medium',
    cut_off: true,
    corners: [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 50 },
      { x: 0, y: 50 },
    ],
  };
  const result = reviewSuggestion({
    suggestion,
    corners: flatRow(),
    dividerCount: 3,
    labelTaken: true,
    hasSection: false,
  });
  assert.equal(result.count, 5);
  assert.deepEqual(result.reasons, [
    'count_differs',
    'numbers_differ',
    'corners_moved',
    'ai_uncertain',
    'cut_off',
    'start_unknown',
    'label_taken',
    'no_section',
  ]);
});

test('reviewSuggestion uses the divider count when the AI count is null', () => {
  const suggestion = {
    graves: null,
    number_low: null,
    number_high: null,
    first_grave: 'unknown',
    certainty: 'high',
    cut_off: false,
    corners: [
      { x: 100, y: 100 },
      { x: 500, y: 100 },
      { x: 500, y: 160 },
      { x: 100, y: 160 },
    ],
  };
  assert.deepEqual(
    reviewSuggestion({
      suggestion,
      corners: flatRow(),
      dividerCount: 6,
      labelTaken: false,
    }),
    { count: 6, reasons: ['start_unknown'] },
  );
  assert.deepEqual(
    reviewSuggestion({
      suggestion,
      corners: flatRow(),
      dividerCount: null,
      labelTaken: false,
    }).reasons,
    ['count_unread', 'start_unknown'],
  );
});

test('createSuggestedRowsCommand: two commands from equal documents give different ids', () => {
  const first = createSuggestedRowsCommand(parse(BASE), [
    { section: 'II', label: '1', corners: flatRow(100, 100) },
  ]);
  const second = createSuggestedRowsCommand(parse(BASE), [
    { section: 'II', label: '1', corners: flatRow(100, 100) },
  ]);
  assert.equal(first.ids[0].startsWith('l-II-1-single-'), true);
  assert.notEqual(first.ids[0], second.ids[0]);
});

test('createSuggestedRowsCommand: redo after undo gives the same ids', () => {
  const doc = parse(BASE);
  const history = createHistory();
  const cmd = createSuggestedRowsCommand(doc, [
    { section: 'II', label: '1', corners: flatRow(100, 100) },
    { section: 'II', label: '2', corners: flatRow(100, 300) },
  ]);
  history.execute(cmd, doc);
  const ids = [...cmd.ids];
  history.undo(doc);
  history.redo(doc);
  assert.deepEqual(cmd.ids, ids);
  assert.deepEqual(
    ids.map((id) => resolve(doc, id)?.getAttribute('id')),
    ids,
  );
});

test('createSuggestedRowsCommand: undo removes only its own rows', () => {
  const doc = parse(BASE);
  const history = createHistory();
  const other = createSuggestedRowsCommand(doc, [
    { section: 'II', label: '3', corners: flatRow(100, 100) },
  ]);
  history.execute(other, doc);
  const mine = createSuggestedRowsCommand(doc, [
    { section: 'II', label: '4', corners: flatRow(100, 300) },
    { section: 'II', label: '5', corners: flatRow(100, 500) },
  ]);
  history.execute(mine, doc);
  history.undo(doc);
  for (const id of mine.ids) assert.equal(resolve(doc, id), null);
  assert.ok(resolve(doc, other.ids[0]));
});

test('createSuggestedRowsCommand: ids in one batch are distinct even when the numbers repeat', () => {
  const doc = parse(BASE);
  const cmd = createSuggestedRowsCommand(doc, [
    { section: 'II', label: '5', corners: flatRow(100, 100) },
    { section: 'II', label: '5', corners: flatRow(100, 300) },
  ]);
  assert.equal(new Set(cmd.ids).size, 2);
  createHistory().execute(cmd, doc);
  assert.ok(resolve(doc, cmd.ids[0]));
  assert.ok(resolve(doc, cmd.ids[1]));
});

test('suggested rows that clash with another editor new row move, and undo still removes exactly them', () => {
  // This editor accepts suggestions for rows 5 and 6 of section II; another editor adds row 5.
  const ackSvg = BASE;
  const doc = parse(BASE);
  const history = createHistory();
  const mine = createSuggestedRowsCommand(doc, [
    { section: 'II', label: '5', corners: flatRow(100, 100) },
    { section: 'II', label: '6', corners: flatRow(100, 300) },
  ]);
  history.execute(mine, doc);

  const remoteDoc = parse(BASE);
  const remote = createRowCommand(remoteDoc, {
    section: 'II',
    line: 5,
    points: flatRow(100, 500),
  });
  createHistory().execute(remote, remoteDoc);
  const remoteSvg = serialize(remoteDoc);
  const remoteId = remote.id;

  const merged = mergeOthersIntoDocument(doc, { acknowledgedSvg: ackSvg, remoteSvg });
  assert.deepEqual(merged.conflicts, []);
  const moved = moveOwnNewNumbers(doc, { ownNewIds: mine.ids, otherNewIds: [remoteId] });

  // Own rows keep their order and move together to the next free numbers: 5, 6 -> 6, 7.
  assert.deepEqual(
    moved.rowMoves.map((m) => [m.from, m.to]),
    [
      ['5', '6'],
      ['6', '7'],
    ],
  );
  assert.equal(resolve(doc, mine.ids[0]).getAttribute('data-line'), '6');
  assert.equal(resolve(doc, mine.ids[1]).getAttribute('data-line'), '7');
  assert.equal(resolve(doc, remoteId).getAttribute('data-line'), '5');

  // Undo of the suggestion command after the move removes exactly its own rows.
  history.undo(doc);
  for (const id of mine.ids) assert.equal(resolve(doc, id), null);
  assert.ok(resolve(doc, remoteId));
  const lineIds = [...walkElements(doc.documentElement)]
    .filter((el) => el.getAttribute('data-kind') === 'line')
    .map((el) => el.getAttribute('id'));
  assert.deepEqual(lineIds, [remoteId]);
});

/**
 * Stands in for the editor's rowCandidates: a frame along the axis it is given, and the
 * divider points of the image (on the physical divider lines) as positions along that frame.
 * The same frame and projection the editor uses, so a wrong axis puts the lines in the wrong place.
 */
function fakeRowCandidates(dividerPoints) {
  return async (corners, axis) => {
    const frame = rowFrame(corners, axis);
    if (!frame) return { reason: 'rowDetectTooSmall' };
    const cands = dividerPoints.map(
      (p) => (p.x - frame.start.x) * frame.u.x + (p.y - frame.start.y) * frame.u.y,
    );
    return { frame, cands };
  };
}

/** Points on the divider lines at the given fractions of a row from `from` to `to`. */
function dividersAt(fractions, from, to) {
  return fractions.map((f) => ({
    x: from.x + (to.x - from.x) * f,
    y: from.y + (to.y - from.y) * f,
  }));
}

/** Cumulative fractions of the grave widths (left to right): the dividers between graves. */
function cumulative(shares) {
  const out = [];
  let at = 0;
  for (const s of shares.slice(0, -1)) {
    at += s;
    out.push(at);
  }
  return out;
}

/**
 * Stores a measured suggestion as the editor does, then lays it out. Returns the widest grave's
 * centre along the row's axis, the stored widths and the row's stored ends.
 */
function storeAndLayOut(corners, startKnown, widths, count, axisOf) {
  const doc = parse(BASE);
  const cmd = createSuggestedRowsCommand(doc, [
    { section: 'II', label: '4', corners, graveCount: count, widths, startKnown },
  ]);
  createHistory().execute(cmd, doc);
  const row = resolve(doc, cmd.ids[0]);
  const layout = getGraveLayout(row, count, widths.map(Number));
  const widest = layout.graves.reduce((best, g) => {
    const size = bounds(g.points);
    const span = axisOf(size);
    return !best || span > best.span ? { g, span, size } : best;
  }, null);
  const size = widest.size;
  return {
    stored: row.getAttribute('data-grave-widths').split(',').map(Number),
    ends: [Number(row.getAttribute('data-start')), Number(row.getAttribute('data-end'))],
    widestCentre: axisOf({ x0: size.x0, x1: size.x1, y0: size.y0, y1: size.y1 }, true),
  };
}

test('uneven widths, first grave at the left or the right: the widest grave lands on its physical place', async () => {
  // Physical graves from the left: 20 %, 20 %, 40 %, 20 % of a 400-pixel row (count 4).
  const shares = [0.2, 0.2, 0.4, 0.2];
  const from = { x: 100, y: 110 };
  const to = { x: 500, y: 110 };
  const lines = dividersAt(cumulative(shares), from, to);
  for (const side of ['left', 'right']) {
    const corners = startAtFirstGrave(flatRow(100, 100, 400, 20), side).corners;
    assert.equal(startAtFirstGrave(flatRow(100, 100, 400, 20), side).known, true);
    const measured = await measureSuggestedRow(corners, true, fakeRowCandidates(lines));
    // From the row's start: the graves are the physical ones, read from the first grave's side.
    const fromStart = side === 'left' ? shares : [...shares].reverse();
    const widths = suggestionWidths(measured, 4);
    assert.equal(widths.length, 4);
    widths.forEach((w, i) => {
      assert.ok(Math.abs(Number(w) - fromStart[i] * 4 * 2.1) < 0.01, `${side} width ${i}: ${w}`);
    });
    const result = storeAndLayOut(corners, true, widths, 4, (b, centre) =>
      centre ? (b.x0 + b.x1) / 2 : b.x1 - b.x0,
    );
    assert.deepEqual(result.ends, [3, 1]);
    // The widest grave (40 %) sits between 40 % and 80 % of the row: centre at 60 %, x = 340.
    assert.ok(Math.abs(result.widestCentre - 340) < 2, `${side} centre ${result.widestCentre}`);
  }
});

test('uneven widths on a vertical row: top and bottom first grave put the widest on its place', async () => {
  const shares = [0.2, 0.2, 0.4, 0.2];
  const from = { x: 110, y: 100 };
  const to = { x: 110, y: 500 };
  const lines = dividersAt(cumulative(shares), from, to);
  for (const side of ['top', 'bottom']) {
    const rect = [
      { x: 100, y: 100 },
      { x: 120, y: 100 },
      { x: 120, y: 500 },
      { x: 100, y: 500 },
    ];
    const corners = startAtFirstGrave(rect, side).corners;
    assert.equal(startAtFirstGrave(rect, side).known, true);
    const measured = await measureSuggestedRow(corners, true, fakeRowCandidates(lines));
    const fromStart = side === 'top' ? shares : [...shares].reverse();
    const widths = suggestionWidths(measured, 4);
    widths.forEach((w, i) => {
      assert.ok(Math.abs(Number(w) - fromStart[i] * 4 * 2.1) < 0.01, `${side} width ${i}: ${w}`);
    });
    const result = storeAndLayOut(corners, true, widths, 4, (b, centre) =>
      centre ? (b.y0 + b.y1) / 2 : b.y1 - b.y0,
    );
    assert.ok(Math.abs(result.widestCentre - 340) < 2, `${side} centre ${result.widestCentre}`);
  }
});

test('a row with 2 deep graves (the side across is longer than the row) is measured along the row', async () => {
  // Row length 100 along x; the graves are deep, so the sides across are 110 long.
  // Physical graves from the left: 30 % and 70 %.
  const rect = [
    { x: 100, y: 100 },
    { x: 200, y: 100 },
    { x: 200, y: 210 },
    { x: 100, y: 210 },
  ];
  const lines = dividersAt([0.3], { x: 100, y: 155 }, { x: 200, y: 155 });
  for (const side of ['left', 'right']) {
    const corners = startAtFirstGrave(rect, side, 0).corners;
    assert.equal(startAtFirstGrave(rect, side, 0).known, true);
    const measured = await measureSuggestedRow(corners, true, fakeRowCandidates(lines));
    const fromStart = side === 'left' ? [0.3, 0.7] : [0.7, 0.3];
    const widths = suggestionWidths(measured, 2);
    widths.forEach((w, i) => {
      assert.ok(Math.abs(Number(w) - fromStart[i] * 2 * 2.1) < 0.01, `${side} width ${i}: ${w}`);
    });
    const result = storeAndLayOut(corners, true, widths, 2, (b, centre) =>
      centre ? (b.x0 + b.x1) / 2 : b.x1 - b.x0,
    );
    // The widest grave is the 70 % one: centre at 65 % of the row, x = 165.
    assert.ok(Math.abs(result.widestCentre - 165) < 2, `${side} centre ${result.widestCentre}`);
  }
});

test('an unknown start takes the direction from chooseRowEnds, and stores those ends', () => {
  const corners = flatRow(100, 100, 400, 20);
  const direction = suggestedRowDirection(corners, false);
  assert.deepEqual(direction.ends, chooseRowEnds(corners));
  const start = sideMidpoint(corners, direction.ends.start);
  const end = sideMidpoint(corners, direction.ends.end);
  assert.deepEqual(direction.axis, { x: end.x - start.x, y: end.y - start.y });
  const doc = parse(BASE);
  const cmd = createSuggestedRowsCommand(doc, [
    { section: 'II', label: '9', corners, graveCount: 3, startKnown: false },
  ]);
  createHistory().execute(cmd, doc);
  const row = resolve(doc, cmd.ids[0]);
  assert.equal(Number(row.getAttribute('data-start')), direction.ends.start);
  assert.equal(Number(row.getAttribute('data-end')), direction.ends.end);
});

test('a known start is stored as 3 and 1, and its axis runs from edge 3 to edge 1', () => {
  const corners = startAtFirstGrave(flatRow(100, 100, 400, 20), 'right').corners;
  const { ends, axis } = suggestedRowDirection(corners, true);
  assert.deepEqual(ends, { start: 3, end: 1 });
  assert.ok(axis.x < 0 && Math.abs(axis.y) < 1e-9, `axis ${JSON.stringify(axis)}`);
});

test('markCropDuplicates marks a row that another crop also sees, and keeps both', () => {
  // Two crops overlap by 100 px in background pixels; the same row is seen in both.
  const crops = [
    {
      n: 0,
      x: 0,
      y: 0,
      rows: [
        {
          corners: [
            [500, 100],
            [700, 100],
            [700, 140],
            [500, 140],
          ],
        },
      ],
    },
    {
      n: 1,
      x: 400,
      y: 0,
      rows: [
        {
          corners: [
            [0, 100],
            [220, 100],
            [220, 140],
            [0, 140],
          ],
        },
      ],
    },
  ];
  markCropDuplicates(crops);
  const [a] = crops[0].rows;
  const [b] = crops[1].rows;
  assert.equal(a.dup.level, 'likely');
  assert.deepEqual(a.dup.with, [{ crop: 2, index: 0, level: 'likely' }]);
  assert.equal(b.dup.level, 'likely');
  assert.deepEqual(b.dup.with, [{ crop: 1, index: 0, level: 'likely' }]);
});

test('markCropDuplicates leaves rows of one crop alone and marks nothing far apart', () => {
  const crops = [
    {
      n: 0,
      x: 0,
      y: 0,
      rows: [
        {
          corners: [
            [10, 10],
            [200, 10],
            [200, 50],
            [10, 50],
          ],
        },
        {
          corners: [
            [10, 10],
            [200, 10],
            [200, 50],
            [10, 50],
          ],
        },
      ],
    },
    {
      n: 1,
      x: 1000,
      y: 0,
      rows: [
        {
          corners: [
            [10, 10],
            [200, 10],
            [200, 50],
            [10, 50],
          ],
        },
      ],
    },
  ];
  markCropDuplicates(crops);
  for (const row of [...crops[0].rows, ...crops[1].rows]) assert.equal(row.dup, undefined);
});

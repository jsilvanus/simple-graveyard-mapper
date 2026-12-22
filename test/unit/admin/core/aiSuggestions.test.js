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
  keepFewerReasons,
  overlapsExistingRow,
  overlapsSuggestion,
  reviewSuggestion,
  roughQuad,
  startAtFirstGrave,
} from '../../../../src/web/admin/core/aiSuggestions.js';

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

const area = (points) => {
  let sum = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    sum += p.x * q.y - q.x * p.y;
  });
  return Math.abs(sum) / 2;
};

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

test('roughQuad returns the box for a horizontal, vertical or near-axis row', () => {
  const rect = { x0: 10, y0: 20, x1: 110, y1: 60 };
  const box = [
    { x: 10, y: 20 },
    { x: 110, y: 20 },
    { x: 110, y: 60 },
    { x: 10, y: 60 },
  ];
  assert.deepEqual(roughQuad(rect, 0), box);
  assert.deepEqual(roughQuad(rect, 1.5), box);
  assert.deepEqual(roughQuad(rect, -1.9), box);
  assert.deepEqual(roughQuad(rect, 89), box);
  assert.deepEqual(roughQuad(rect, -90), box);
});

test('roughQuad solves a rotated row whose bounding box is the rect', () => {
  for (const angle of [6, -11, 30, -25]) {
    const truth = rotatedRect(300, 300, 400, 60, angle);
    const rect = bounds(truth);
    const quad = roughQuad(rect, angle);
    // Same bounding box, same area, and the long side runs at the given tilt.
    const q = bounds(quad);
    assert.ok(Math.abs(q.x0 - rect.x0) < 1e-6 && Math.abs(q.x1 - rect.x1) < 1e-6, `x ${angle}`);
    assert.ok(Math.abs(q.y0 - rect.y0) < 1e-6 && Math.abs(q.y1 - rect.y1) < 1e-6, `y ${angle}`);
    assert.ok(Math.abs(area(quad) - 400 * 60) < 1e-4, `area ${angle}`);
    const long = len(quad[0], quad[1]);
    assert.ok(Math.abs(long - 400) < 1e-4, `long side ${angle}`);
    const tilt = (Math.atan2(quad[1].y - quad[0].y, quad[1].x - quad[0].x) * 180) / Math.PI;
    assert.ok(Math.abs(tilt - angle) < 1e-4, `tilt ${angle} got ${tilt}`);
  }
});

test('roughQuad uses the box near 45 degrees, where the solve is singular', () => {
  const rect = { x0: 0, y0: 0, x1: 100, y1: 100 };
  assert.equal(roughQuad(rect, 45).length, 4);
  assert.deepEqual(roughQuad(rect, 45)[1], { x: 100, y: 0 });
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

test('createSuggestedRowsCommand: unknown start leaves the start defaults and sets no ends', () => {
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

test('keepFewerReasons keeps the suggestion with fewer reasons of an overlapping pair', () => {
  const items = [
    { id: 'a', corners: flatRow(100, 100), reasons: ['count_unread', 'ai_uncertain'] },
    { id: 'b', corners: flatRow(102, 101), reasons: [] },
    { id: 'c', corners: flatRow(100, 400), reasons: ['cut_off'] },
  ];
  assert.deepEqual(
    keepFewerReasons(items).map((i) => i.id),
    ['b', 'c'],
  );
});

test('reviewSuggestion: an agreeing, confident suggestion has no reasons', () => {
  const suggestion = {
    graves: 4,
    number_low: 1,
    number_high: 4,
    first_grave: 'left',
    certainty: 'high',
    cut_off: false,
    rect: { x0: 100, y0: 100, x1: 500, y1: 160 },
  };
  assert.deepEqual(
    reviewSuggestion({
      suggestion,
      corners: flatRow(),
      cornerConfident: true,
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
    rect: { x0: 0, y0: 0, x1: 50, y1: 50 },
  };
  const result = reviewSuggestion({
    suggestion,
    corners: flatRow(),
    cornerConfident: false,
    dividerCount: 3,
    labelTaken: true,
    hasSection: false,
  });
  assert.equal(result.count, 5);
  assert.deepEqual(result.reasons, [
    'count_differs',
    'numbers_differ',
    'corners_uncertain',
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
    rect: { x0: 100, y0: 100, x1: 500, y1: 160 },
  };
  assert.deepEqual(
    reviewSuggestion({
      suggestion,
      corners: flatRow(),
      cornerConfident: true,
      dividerCount: 6,
      labelTaken: false,
    }),
    { count: 6, reasons: ['start_unknown'] },
  );
  assert.deepEqual(
    reviewSuggestion({
      suggestion,
      corners: flatRow(),
      cornerConfident: true,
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

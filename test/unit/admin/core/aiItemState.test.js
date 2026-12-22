import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  beginDrag,
  canAccept,
  createItemActions,
  discardItem,
  newItemState,
} from '../../../../src/web/admin/core/aiItemState.js';

/**
 * A long, flat row. Its longer side is far more than DEEP_ROW_MAX_RATIO times the shorter, so one
 * axis is measured. The drags below only nudge a corner, which keeps it that way; a row that
 * turned deep would be measured along both axes, one after the other.
 */
const BASE = [
  { x: 0, y: 0 },
  { x: 2000, y: 0 },
  { x: 2000, y: 60 },
  { x: 0, y: 60 },
];
/** The top-right corner nudged, and the bottom-left corner nudged. */
const P1 = { x: 1995, y: 5 };
const P2 = { x: 5, y: 55 };

/** rowCandidates that resolves only when the test says so. Each call is one measurement axis. */
function controllable() {
  const calls = [];
  const rowCandidates = (corners, axis) =>
    new Promise((resolve, reject) => calls.push({ corners, axis, resolve, reject }));
  return { calls, rowCandidates };
}

/** Finds no divider: the measurement is valid, the count is unread. */
const NO_DIVIDERS = { reason: 'rowDetectTooSmall' };

/** The corners as a sorted list of points, so the order the row is stored in does not matter. */
function key(points) {
  return points
    .map((p) => `${p.x},${p.y}`)
    .sort()
    .join(' ');
}

function makeItem(base = BASE) {
  const aiCorners = [
    { x: 0, y: 0 },
    { x: 2000, y: 0 },
    { x: 2000, y: 60 },
    { x: 0, y: 60 },
  ];
  return {
    id: 'r1',
    suggestion: {
      graves: 4,
      number_low: 1,
      number_high: 4,
      first_grave: 'left',
      certainty: 'high',
      cut_off: false,
      corners: aiCorners,
    },
    aiCorners,
    angle: 0,
    firstGrave: 'left',
    baseCorners: base.map((p) => ({ ...p })),
    corners: base.map((p) => ({ ...p })),
    cornerConfident: true,
    adjusted: false,
    section: 'II',
    label: '90',
    userCount: null,
    measured: null,
    startKnown: false,
    ends: null,
    endsManual: false,
    count: null,
    widths: [],
    reasons: [],
    ...newItemState(),
  };
}

/** What the editor's pointer move does to a dragged corner. */
function moveCorner(it, index, p) {
  it.corners[index] = { x: p.x, y: p.y };
}

function setup({ taken = () => false } = {}) {
  const c = controllable();
  const actions = createItemActions({ rowCandidates: c.rowCandidates, isLabelTaken: taken });
  return { ...c, actions };
}

/** A first measurement of the item, resolved, so it has a stored result. */
async function measured(it, ctl) {
  const first = ctl.actions.measure(it);
  ctl.calls[ctl.calls.length - 1].resolve(NO_DIVIDERS);
  await first;
  assert.ok(it.measured, 'the first measurement is stored');
}

test('a second handle drag during the first measurement: the first result does not overwrite the second drag', async () => {
  const ctl = setup();
  const it = makeItem();
  await measured(it, ctl);

  beginDrag(it);
  moveCorner(it, 1, P1);
  const first = ctl.actions.endDrag(it);
  const firstCall = ctl.calls[ctl.calls.length - 1];

  // The second drag starts while the first is still being measured.
  beginDrag(it);
  moveCorner(it, 3, P2);
  const expected = key(it.corners);

  firstCall.resolve(NO_DIVIDERS);
  await first;
  assert.equal(key(it.corners), expected, 'the second drag keeps its corners');
  assert.equal(it.measuring, true, 'the item stays locked for the second drag');

  const second = ctl.actions.endDrag(it);
  ctl.calls[ctl.calls.length - 1].resolve(NO_DIVIDERS);
  await second;
  assert.equal(it.measuring, false);
  assert.equal(key(it.measuredCorners), expected);
  assert.equal(key(it.corners), expected);
});

test('recounting all rows during a measurement keeps the dragged corners', async () => {
  const ctl = setup();
  const it = makeItem();
  await measured(it, ctl);

  beginDrag(it);
  moveCorner(it, 1, P1);
  const dragged = key(it.corners);
  const pending = ctl.actions.endDrag(it);

  // Accepting another row recounts every row while this one is measured.
  ctl.actions.recount(it);
  assert.equal(key(it.corners), dragged, 'the corners are not put back');
  assert.equal(it.measuring, true);

  ctl.calls[ctl.calls.length - 1].resolve(NO_DIVIDERS);
  await pending;
  assert.equal(key(it.corners), dragged, 'the finished measurement keeps the dragged corners');
  assert.equal(key(it.measuredCorners), dragged);
});

test('two measurements finishing in reverse order: the later one is the result', async () => {
  const ctl = setup();
  const it = makeItem();
  await measured(it, ctl);

  const otherBase = [BASE[0], P1, BASE[2], BASE[3]];
  it.baseCorners = otherBase.map((p) => ({ ...p }));
  const older = ctl.actions.measure(it);
  const olderCall = ctl.calls[ctl.calls.length - 1];

  it.baseCorners = BASE.map((p) => ({ ...p }));
  const newer = ctl.actions.measure(it);
  const newerCall = ctl.calls[ctl.calls.length - 1];

  newerCall.resolve(NO_DIVIDERS);
  await newer;
  assert.equal(key(it.measuredCorners), key(BASE));
  const stored = it.measured;

  olderCall.resolve(NO_DIVIDERS);
  await older;
  assert.equal(it.measured, stored, 'the older result is dropped');
  assert.equal(key(it.measuredCorners), key(BASE));
  assert.equal(it.measuring, false);
});

test('the first of two measurements to finish does not unlock the item', async () => {
  const ctl = setup();
  const it = makeItem();
  const older = ctl.actions.measure(it);
  const olderCall = ctl.calls[ctl.calls.length - 1];
  const newer = ctl.actions.measure(it);
  const newerCall = ctl.calls[ctl.calls.length - 1];

  olderCall.resolve(NO_DIVIDERS);
  await older;
  assert.equal(it.measuring, true, 'the newer measurement still runs');
  assert.equal(canAccept(it), false);

  newerCall.resolve(NO_DIVIDERS);
  await newer;
  assert.equal(it.measuring, false);
  assert.equal(canAccept(it), true);
});

test('a cancelled drag restores the corners from before it, measures again, and is recounted without going back', async () => {
  const ctl = setup();
  const it = makeItem();
  await measured(it, ctl);

  beginDrag(it);
  moveCorner(it, 1, P1);
  const firstDrag = ctl.actions.endDrag(it);
  const firstDragCall = ctl.calls[ctl.calls.length - 1];

  // A second drag starts from the corners of the first, then is cancelled.
  beginDrag(it);
  const before = key(it.corners);
  moveCorner(it, 3, P2);
  const cancelled = ctl.actions.cancelDrag(it);
  assert.equal(key(it.corners), before, 'the corners from before the drag come back');
  const cancelCall = ctl.calls[ctl.calls.length - 1];

  // Another row is accepted while the cancelled drag is measured again.
  ctl.actions.recount(it);
  assert.equal(key(it.corners), before);

  firstDragCall.resolve(NO_DIVIDERS);
  await firstDrag;
  assert.equal(it.measuring, true, 'the cancelled drag is still being measured');

  cancelCall.resolve(NO_DIVIDERS);
  await cancelled;
  assert.equal(it.measuring, false, 'the row is not left locked');
  assert.equal(key(it.corners), before);
});

test('a failing measurement leaves the row usable and unlocked, with no unhandled rejection', async () => {
  const ctl = setup();
  const it = makeItem();
  const failing = ctl.actions.measure(it);
  ctl.calls[ctl.calls.length - 1].reject(new Error('boom'));
  assert.equal(await failing, false);
  assert.equal(it.measuring, false);
  assert.equal(canAccept(it), true);
  assert.equal(it.unread, true);
  assert.ok(it.reasons.includes('count_unread'));
  assert.deepEqual(key(it.corners), key(BASE));
});

test('a failing measurement keeps the old measurement only while its corners still apply', async () => {
  const ctl = setup();
  const it = makeItem();
  await measured(it, ctl);
  const stored = it.measured;
  const reasonsBefore = [...it.reasons];

  // Same corners: the old measurement still applies, so the reasons are the same as before.
  const again = ctl.actions.measure(it);
  ctl.calls[ctl.calls.length - 1].reject(new Error('boom'));
  await again;
  assert.equal(it.measured, stored);
  assert.equal(it.unread, false);
  assert.deepEqual(it.reasons, reasonsBefore);

  // Dragged corners: the old measurement does not apply, the row is marked unread.
  beginDrag(it);
  moveCorner(it, 1, P1);
  const dragged = ctl.actions.endDrag(it);
  ctl.calls[ctl.calls.length - 1].reject(new Error('boom'));
  await dragged;
  assert.equal(it.measured, null);
  assert.equal(it.unread, true);
  assert.equal(it.measuring, false);
  assert.ok(it.reasons.includes('count_unread'));
  assert.equal(key(it.corners), key(it.baseCorners));
});

test('dragging does not change the stored measurement', async () => {
  const ctl = setup();
  const it = makeItem();
  await measured(it, ctl);
  const snapshot = structuredClone(it.measured);

  beginDrag(it);
  moveCorner(it, 1, P1);
  moveCorner(it, 3, P2);
  assert.deepEqual(it.measured, snapshot);
  assert.deepEqual(it.measured.plans, snapshot.plans);
});

test('accepting is off while an item is measured, and on again after', async () => {
  const ctl = setup();
  const it = makeItem();
  const pending = ctl.actions.measure(it);
  assert.equal(canAccept(it), false);
  ctl.calls[ctl.calls.length - 1].resolve(NO_DIVIDERS);
  await pending;
  assert.equal(canAccept(it), true);
});

test('labels and sections update while measuring; corners and widths do not', async () => {
  let taken = false;
  const ctl = setup({ taken: () => taken });
  const it = makeItem();
  await measured(it, ctl);

  beginDrag(it);
  moveCorner(it, 1, P1);
  const dragged = key(it.corners);
  const pending = ctl.actions.endDrag(it);

  taken = true;
  it.section = null;
  ctl.actions.recount(it);
  assert.ok(it.reasons.includes('label_taken'));
  assert.ok(it.reasons.includes('no_section'));
  assert.equal(key(it.corners), dragged);

  ctl.calls[ctl.calls.length - 1].resolve(NO_DIVIDERS);
  await pending;
});

test('an item discarded mid-drag is not locked and its measurement is dropped', async () => {
  const ctl = setup();
  const it = makeItem();
  await measured(it, ctl);
  const stored = it.measured;

  beginDrag(it);
  moveCorner(it, 1, P1);
  const pending = ctl.actions.endDrag(it);
  discardItem(it);
  assert.equal(it.drag, null);
  assert.equal(canAccept(it), true);

  ctl.calls[ctl.calls.length - 1].resolve(NO_DIVIDERS);
  await pending;
  assert.equal(it.measured, stored, 'the dropped result is not stored');
  assert.equal(it.measuring, false);
});

test('cancel or end without a drag does nothing and reports false', async () => {
  const ctl = setup();
  const it = makeItem();
  assert.equal(await ctl.actions.cancelDrag(it), false);
  assert.equal(await ctl.actions.endDrag(it), false);
  assert.equal(it.measuring, false);
});

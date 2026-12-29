/**
 * The state of one suggested row in the AI review list, without the DOM: the measurement number
 * that tells the current measurement from an old one, the corner drag, and the recount guard.
 * aiMapping.js uses these for every item, so the rules can be tested without a browser (see
 * test/unit/admin/core/aiItemState.test.js).
 */

import {
  chooseSuggestedRow,
  measureRowPlans,
  reviewSuggestion,
  suggestionWidths,
} from './aiSuggestions.js';

/** Review reasons that depend on neither the corners nor the measurement: they update while measuring. */
const MEASUREMENT_FREE_REASONS = ['label_taken', 'no_section'];
/** Review reasons about the count, which a count typed by a person settles. */
const COUNT_REASONS = ['count_differs', 'count_unread', 'numbers_differ'];

/** The fields every item starts with, on top of its suggestion fields. */
export function newItemState() {
  return {
    /** Raised by every measurement and every drag start; a result is kept only for the current number. */
    measureNo: 0,
    measuring: false,
    /** `{ saved }` while a corner handle is dragged: the corners from before the drag. */
    drag: null,
    /** The base corners the stored measurement was made for. */
    measuredCorners: null,
    /** True when the last measurement failed and there is no measurement that still applies. */
    unread: false,
  };
}

export function copyPoints(points) {
  return points.map((p) => ({ x: p.x, y: p.y }));
}

function samePoints(a, b) {
  return (
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((p, i) => p.x === b[i].x && p.y === b[i].y)
  );
}

/** Accepting waits until the item is measured: its corners, ends and widths are not settled before. */
export function canAccept(it) {
  return !it.measuring;
}

function startMeasure(it) {
  it.measureNo += 1;
  it.measuring = true;
  return it.measureNo;
}

/** Keeps the reasons in their order; the measurement-free ones take the fresh state. */
function withMeasurementFreeReasons(current, fresh) {
  const out = current.filter((r) => !MEASUREMENT_FREE_REASONS.includes(r) || fresh.includes(r));
  for (const r of fresh) {
    if (MEASUREMENT_FREE_REASONS.includes(r) && !out.includes(r)) out.push(r);
  }
  return out;
}

/** The fields and reasons of an item as the current measurement and count give them, or null when there is nothing yet. */
function reviewOf(it, isLabelTaken) {
  const labelTaken = isLabelTaken(it);
  // The side the person picked for the first grave counts as known; the AI's value is used otherwise.
  const suggestion = {
    ...it.suggestion,
    corners: it.aiCorners,
    first_grave: it.firstGrave ?? it.suggestion.first_grave,
  };
  const hasSection = Boolean(it.section);
  const typedCount = (it.userCount ?? null) !== null;
  const reasonsFor = (reasons) =>
    typedCount ? reasons.filter((r) => !COUNT_REASONS.includes(r)) : reasons;

  if (!it.measured) {
    if (!it.unread) return null;
    // A failed measurement: no divider count, so the row is checked until a count is typed.
    const review = reviewSuggestion({
      suggestion,
      corners: it.adjusted ? null : it.corners,
      dividerCount: null,
      labelTaken,
      hasSection,
      startKnown: false,
    });
    return {
      fields: {
        startKnown: false,
        ends: null,
        endsManual: false,
        count: it.userCount ?? review.count,
        widths: [],
      },
      reasons: reasonsFor(review.reasons),
    };
  }

  // The axis follows the typed count, else the AI's (see chooseSuggestedRow).
  const chosen = chooseSuggestedRow(it.measured, it.userCount ?? it.suggestion.graves ?? null);
  const review = reviewSuggestion({
    suggestion,
    // Until the corners are adjusted by hand, they are compared with the server's rectangle.
    corners: it.adjusted ? null : chosen.corners,
    dividerCount: chosen.dividerCount,
    labelTaken,
    hasSection,
    startKnown: chosen.startKnown,
  });
  const count = it.userCount ?? review.count;
  return {
    fields: {
      // A copy: a drag changes the item's corners, never the stored measurement.
      corners: copyPoints(chosen.corners),
      startKnown: chosen.startKnown,
      ends: chosen.ends,
      endsManual: chosen.endsManual,
      count,
      widths: suggestionWidths(chosen.measured, count),
    },
    reasons: reasonsFor(review.reasons),
  };
}

/**
 * Reviews an item again from its measurement and count. While it is being measured, its corners,
 * ends, count and widths belong to that measurement and are left alone; only the reasons that do
 * not depend on them (label taken, no section) are updated.
 *
 * @param {any} it
 * @param {(item: any) => boolean} isLabelTaken
 */
export function recountItem(it, isLabelTaken) {
  const next = reviewOf(it, isLabelTaken);
  if (!next) return;
  if (it.measuring) {
    it.reasons = withMeasurementFreeReasons(it.reasons, next.reasons);
    return;
  }
  Object.assign(it, next.fields);
  it.reasons = next.reasons;
}

/**
 * Measures the item's base corners and recounts it. A result is kept only if no newer measurement
 * or drag has started since (the number), so an older one that finishes late is dropped and the
 * first to finish does not clear `measuring` for the one still running. A failed measurement
 * never leaves the item locked: the old measurement is kept if its corners still apply, else the
 * item is marked unread. Never rejects.
 *
 * @returns {Promise<boolean>} true when the result was kept without an error
 */
async function measureItem(it, measure, recount) {
  const no = startMeasure(it);
  const base = copyPoints(it.baseCorners);
  let result = null;
  let failed = false;
  try {
    result = await measure(base);
  } catch {
    failed = true;
  }
  if (it.measureNo !== no) return false;
  it.measuring = false;
  if (failed) {
    if (!(it.measured && samePoints(it.measuredCorners, it.baseCorners))) {
      it.measured = null;
      it.measuredCorners = null;
      it.unread = true;
    }
  } else {
    it.measured = result;
    it.measuredCorners = base;
    it.unread = false;
  }
  recount(it);
  return !failed;
}

/**
 * Pointer down on a corner handle. The corners from before the drag are saved for a cancel, and
 * the item is locked (not accepted) until the drag ends. A measurement still running is dropped.
 */
export function beginDrag(it) {
  startMeasure(it);
  it.drag = it.drag ?? { saved: copyPoints(it.corners) };
}

/** Drops the item's results: it left the list (rejected, or the list is cleared). */
export function discardItem(it) {
  it.drag = null;
  it.measureNo += 1;
  it.measuring = false;
}

/**
 * The item actions bound to the editor. `rowCandidates(corners, axis)` is the divider detection on
 * the map image; `isLabelTaken(item)` is the label check. Each action returns a promise that
 * never rejects.
 *
 * @param {{
 *   rowCandidates: (corners: any, axis: any) => Promise<any>,
 *   isLabelTaken: (item: any) => boolean,
 * }} deps
 */
export function createItemActions({ rowCandidates, isLabelTaken }) {
  const recount = (it) => recountItem(it, isLabelTaken);
  const measureWith = (it) => (corners) =>
    measureRowPlans(corners, it.firstGrave, it.angle, rowCandidates);
  return {
    recount,
    /** Measures the base corners (a new suggestion, or after a drag). */
    measure: (it) => measureItem(it, measureWith(it), recount),
    /** Pointer up: the dragged corners become the base, which is measured again. */
    endDrag(it) {
      if (!it.drag) return Promise.resolve(false);
      it.drag = null;
      it.baseCorners = copyPoints(it.corners);
      it.adjusted = true;
      return measureItem(it, measureWith(it), recount);
    },
    /**
     * A change of the first grave's side: the base corners are measured again. The row is not
     * marked as adjusted, because no corner was moved by hand.
     */
    remeasure(it) {
      it.drag = null;
      return measureItem(it, measureWith(it), recount);
    },
    /** Pointer cancel, tool change, closing the panel: the corners from before the drag come back and are measured again. */
    cancelDrag(it) {
      if (!it.drag) return Promise.resolve(false);
      it.corners = copyPoints(it.drag.saved);
      it.drag = null;
      return measureItem(it, measureWith(it), recount);
    },
  };
}

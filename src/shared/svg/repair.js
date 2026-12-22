import { numberTokens } from './numbers.js';
import { chooseRowEnds, isUsableRowEnds, orientRowEnds, sideMidpoint } from './rowEnds.js';
import { DRAWN_ELEMENTS, KIND_LAYER } from './schema.js';
import { ensureLayer } from './layers.js';
import { isBackgroundItem, planGroupTransform } from './transform.js';
import { attr, walkElements } from './xml.js';

const INDEX = /^(?:0|[1-9]\d*)$/;

/**
 * Repairs problems that the editor can create by itself, so that an existing
 * draft can be opened, re-saved and published without losing any drawn shape.
 *
 * - Rule 3: when two elements share an id, the first keeps it and each later
 *   one gets a fresh `<id>-<n>` id. Nothing is deleted.
 * - Rule 5: a row whose data-start / data-end / data-headstone-edge /
 *   data-entry-edge is out of range or equal is given valid edge indices.
 *
 * Mutates `doc` and returns what changed. Callers show these changes so the
 * person can see them.
 *
 * @param {any} doc
 * @returns {{ changes: { rule: number, id?: string, from?: string, message: string }[] }}
 */
export function repairDocument(doc) {
  const changes = [];
  const root = doc.documentElement;
  if (!root || root.nodeName !== 'svg') return { changes };
  const all = [root, ...walkElements(root)];

  // Rule 3: rename later duplicates.
  const taken = new Set(all.map((el) => attr(el, 'id')).filter((id) => id !== null));
  const seen = new Set();
  for (const el of all) {
    const id = attr(el, 'id');
    if (id === null) continue;
    if (!seen.has(id)) {
      seen.add(id);
      continue;
    }
    let n = 2;
    while (taken.has(`${id}-${n}`)) n += 1;
    const next = `${id}-${n}`;
    taken.add(next);
    seen.add(next);
    el.setAttribute('id', next);
    changes.push({
      rule: 3,
      from: id,
      id: next,
      message: `Duplicate id "${id}" renamed to "${next}"; the first shape keeps "${id}".`,
    });
  }

  // Roads and pathways sitting directly under <svg> (an older replay appended
  // them there when their layer was missing) go into their own layer. Other
  // stray shapes are left as errors for the person to look at.
  for (const el of all) {
    if (el.parentNode !== root || !DRAWN_ELEMENTS.includes(el.nodeName)) continue;
    const kind = attr(el, 'data-kind');
    if (kind !== 'road' && kind !== 'pathway') continue;
    const layer = ensureLayer(doc, KIND_LAYER[kind]);
    layer.appendChild(el);
    changes.push({
      rule: 2,
      id: attr(el, 'id') ?? undefined,
      message: `${kind === 'road' ? 'Road' : 'Pathway'} moved from outside any layer into "${KIND_LAYER[kind]}".`,
    });
  }

  // Background pictures and tilesets belong inside the background layer. An
  // older replay appended them directly under <svg>, and a legacy background
  // layer carried its own asset instead of an item. The editor draws only the
  // items inside the layer, so those pictures vanished on reload.
  repairBackground(doc, changes);

  // Shapes without an id get one, so they can be found, focused and removed.
  for (const el of all) {
    if (!DRAWN_ELEMENTS.includes(el.nodeName) || attr(el, 'id') !== null) continue;
    let n = 1;
    let next = `${el.nodeName}-${n}`;
    while (taken.has(next)) {
      n += 1;
      next = `${el.nodeName}-${n}`;
    }
    taken.add(next);
    seen.add(next);
    el.setAttribute('id', next);
    changes.push({
      rule: 1,
      id: next,
      message: `Shape without an id was given id "${next}" so it can be shown and removed.`,
    });
  }

  // A transform on a group is folded into the shapes below it, which keeps
  // them where they look now, and the attribute is dropped. Groups that cannot
  // be moved exactly keep their error for review.
  for (const el of all) {
    if (el.nodeName !== 'g' || attr(el, 'transform') === null) continue;
    const id = attr(el, 'id') ?? undefined;
    const plan = planGroupTransform(el);
    if (!plan.ok) {
      changes.push({
        rule: 1,
        id,
        message: `Group transform could not be moved into its shapes (${plan.reason}); it is left for review.`,
      });
      continue;
    }
    for (const { el: target, name, value } of plan.edits) {
      if (value === null) target.removeAttribute(name);
      else target.setAttribute(name, value);
    }
    changes.push({ rule: 1, id, message: 'Group transform moved into its shapes.' });
  }

  // Rule 5: row ends. Stored ends that are usable are kept. Missing, invalid or
  // adjacent ends are set from the shape. Rows saved wrong by an earlier error are
  // corrected only when every test in `wrongByEarlierError` holds.
  for (const el of all) {
    const kind = attr(el, 'data-kind');
    if (kind !== 'line' && kind !== 'row') continue;
    const id = attr(el, 'id') ?? undefined;
    const points = pointsOf(el);
    const n = points.length;
    if (n < 3) continue;
    const start = index(attr(el, 'data-start'));
    const end = index(attr(el, 'data-end'));
    const usable = isUsableRowEnds(points, start, end);

    let next = null;
    let message = null;
    let reverseWidths = false;
    if (!usable) {
      next = orientRowEnds(points, chooseRowEnds(points));
      message =
        start === null && end === null
          ? 'Row had no start and end edges; they were set from its shape.'
          : 'Row start and end edges were out of range, equal or adjacent; they were set from its shape.';
    } else if (wrongByEarlierError(el, points, start, end)) {
      next = orientRowEnds(points, chooseRowEnds(points));
      message =
        'Row was divided along its length because of an earlier error; its ends were corrected.';
      // Widths were measured from the edge the detection chose. Only when the
      // corrected start is a different edge do they need turning round.
      reverseWidths = n === 4 && next.start !== measuredFromEdge(points);
    }

    if (next) {
      el.setAttribute('data-start', String(next.start));
      el.setAttribute('data-end', String(next.end));
      el.setAttribute('data-ends', 'shape');
      if (reverseWidths) reverseGraveWidths(el);
      changes.push({ rule: 5, id, message });
    }

    for (const name of ['data-headstone-edge', 'data-entry-edge']) {
      const value = index(attr(el, name));
      if (value !== null && value >= n) {
        // Out of range: fall back to the row's start for entry, end for headstone.
        const fallback = name === 'data-entry-edge' ? (next?.start ?? start) : (next?.end ?? end);
        el.setAttribute(name, String(fallback ?? 0));
        changes.push({ rule: 5, id, message: `${name} was out of range and was reset.` });
      }
    }
  }
  return { changes };
}

function index(value) {
  if (value === null || !INDEX.test(value)) return null;
  return Number(value);
}

function pointsOf(el) {
  const numbers = numberTokens(attr(el, 'points'));
  const pts = [];
  for (let i = 0; i + 1 < numbers.length; i += 2)
    pts.push({ x: Number(numbers[i]), y: Number(numbers[i + 1]) });
  return pts;
}

/**
 * Rows divided along their length by the old choice of ends (D2/D3). Only a row
 * that looks exactly like what the old code saved on creation is changed: no
 * `data-ends`, entry and headstone equal to start and end, and a geometry that
 * clearly calls for the other pair.
 */
function wrongByEarlierError(el, points, start, end) {
  if (attr(el, 'data-ends') !== null) return false;
  if (index(attr(el, 'data-entry-edge')) !== start) return false;
  if (index(attr(el, 'data-headstone-edge')) !== end) return false;
  const n = points.length;
  if (n === 4) {
    const len = (i) => edgeLength(points, i);
    const stored = len(start) + len((start + 2) % 4);
    const other = len((start + 1) % 4) + len((start + 3) % 4);
    return stored >= 2 * other;
  }
  // Five or more points: the stored direction must differ from the shape's by more than 45 degrees.
  const stored = sideMidpoint(points, end);
  const from = sideMidpoint(points, start);
  const dx = stored.x - from.x;
  const dy = stored.y - from.y;
  const chosen = chooseRowEnds(points);
  const wantFrom = sideMidpoint(points, chosen.start);
  const wantTo = sideMidpoint(points, chosen.end);
  const ex = wantTo.x - wantFrom.x;
  const ey = wantTo.y - wantFrom.y;
  const lengths = Math.hypot(dx, dy) * Math.hypot(ex, ey);
  if (lengths === 0) return false;
  // Absolute value: a row running the right way but with its ends swapped is
  // 180 degrees off and must not count as wrong.
  return Math.abs(dx * ex + dy * ey) / lengths < Math.cos(Math.PI / 4);
}

function edgeLength(points, i) {
  const a = points[i];
  const b = points[(i + 1) % points.length];
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** The edge the grave widths were measured from by detection, for a four-point row. */
function measuredFromEdge(points) {
  return edgeLength(points, 0) >= edgeLength(points, 1) ? 3 : 0;
}

/** Grave widths were written in edge order; reverse them with the new direction. */
function reverseGraveWidths(el) {
  const raw = attr(el, 'data-grave-widths');
  if (raw === null) return;
  el.setAttribute('data-grave-widths', raw.split(',').filter(Boolean).reverse().join(','));
}

const BG_ITEM_ATTRS = [
  'data-asset',
  'data-tileset',
  'data-name',
  'data-dx',
  'data-dy',
  'data-scale',
  'data-opacity',
];

/** Moves background items into the background layer and migrates a legacy layer. */
function repairBackground(doc, changes) {
  const root = doc.documentElement;
  const direct = [...root.childNodes].filter((n) => n.nodeType === 1);
  const strays = direct.filter(
    (el) => el.nodeName === 'g' && attr(el, 'data-layer') === null && isBackgroundItem(el),
  );
  const layer =
    strays.length > 0
      ? ensureLayer(doc, 'background')
      : direct.find((el) => attr(el, 'data-layer') === 'background');
  if (!layer) return;

  const hasItems = [...layer.childNodes].some((n) => n.nodeType === 1 && n.nodeName === 'g');
  if (!hasItems && (attr(layer, 'data-asset') !== null || attr(layer, 'data-tileset') !== null)) {
    const taken = new Set([...walkElements(root)].map((el) => attr(el, 'id')));
    let id = 'bg';
    for (let n = 2; taken.has(id); n++) id = `bg-legacy-${n}`;
    const item = doc.createElementNS(root.namespaceURI, 'g');
    item.setAttribute('id', id);
    for (const name of BG_ITEM_ATTRS) {
      const value = attr(layer, name);
      if (value !== null) {
        item.setAttribute(name, value);
        layer.removeAttribute(name);
      }
    }
    layer.appendChild(item);
    changes.push({
      rule: 2,
      id,
      message: 'Background picture moved out of the layer into an item of its own.',
    });
  }

  for (const el of strays) {
    root.removeChild(el);
    layer.appendChild(el);
    changes.push({
      rule: 2,
      id: attr(el, 'id') ?? undefined,
      message: 'Background picture moved from outside any layer into "background".',
    });
  }
}

import { numberTokens } from './numbers.js';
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

  // Rule 5: keep row edge indices inside the polygon and different from each other.
  for (const el of all) {
    const kind = attr(el, 'data-kind');
    if (kind !== 'line' && kind !== 'row') continue;
    const id = attr(el, 'id') ?? undefined;
    const n = Math.floor(numberTokens(attr(el, 'points')).length / 2);
    if (n < 3) continue;
    const rawStart = attr(el, 'data-start');
    const rawEnd = attr(el, 'data-end');
    const start = index(rawStart);
    const end = index(rawEnd);
    // A row with no stored ends gets the ends its shape implies, and they are
    // stored from now on, so its grave direction no longer depends on its size.
    const derived =
      rawStart === null && rawEnd === null && n === 4
        ? shapeEnds(numberTokens(attr(el, 'points')))
        : null;
    const validStart = derived ? derived.start : start !== null && start < n ? start : 0;
    let validEnd = derived
      ? derived.end
      : end !== null && end < n && end !== validStart
        ? end
        : null;
    if (validEnd === null) validEnd = (validStart + Math.floor(n / 2)) % n;
    if (validStart !== start || validEnd !== end) {
      el.setAttribute('data-start', String(validStart));
      el.setAttribute('data-end', String(validEnd));
      changes.push({
        rule: 5,
        id,
        message: derived
          ? 'Row had no start and end edges; they were set from its shape.'
          : 'Row start and end edges were out of range or equal; they were reset.',
      });
    }
    for (const name of ['data-headstone-edge', 'data-entry-edge']) {
      const value = index(attr(el, name));
      if (value !== null && value >= n) {
        el.setAttribute(name, String(name === 'data-entry-edge' ? validStart : validEnd));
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

/**
 * The ends a four-sided row implies from its shape: the shorter opposite pair
 * of edges, so that grave strips run along the row's long axis. A tie gives
 * edges 0 and 2, the same default as before.
 */
function shapeEnds(numbers) {
  const pts = [];
  for (let i = 0; i + 1 < numbers.length && pts.length < 4; i += 2) {
    pts.push({ x: numbers[i], y: numbers[i + 1] });
  }
  const len = (i) => Math.hypot(pts[(i + 1) % 4].x - pts[i].x, pts[(i + 1) % 4].y - pts[i].y);
  const first = len(0) + len(2);
  const second = len(1) + len(3);
  const tolerance = Math.max(1, first, second) * 1e-9;
  return first <= second + tolerance ? { start: 0, end: 2 } : { start: 1, end: 3 };
}

const BG_ITEM_ATTRS = ['data-asset', 'data-tileset', 'data-name', 'data-dx', 'data-dy', 'data-scale', 'data-opacity'];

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
    changes.push({ rule: 2, id, message: 'Background picture moved out of the layer into an item of its own.' });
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

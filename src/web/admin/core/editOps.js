/**
 * Geometry and element operations for the editor. Each function reads the
 * document at call time and returns a command for `commands.js`. Commands
 * hold the values they need, so `do` and `undo` never recompute geometry.
 *
 * All points are rounded to 2 decimals by the SVG core's number format.
 * Element references are either an element `id` or `{ layer: kind }`.
 */

import { parsePoints, parsePathCommands } from '../../../shared/svg/geometry.js';
import { formatNumber } from '../../../shared/svg/numbers.js';
import { SVG_NAMESPACE, LAYER_KINDS } from '../../../shared/svg/schema.js';
import { attributeNames, walkElements } from '../../../shared/svg/xml.js';

export const MIN_POLYGON_POINTS = 3;
export const DEFAULT_CONVERT_TOLERANCE = 0.5;

/**
 * @typedef {string | { layer: string }} ElementRef
 * @typedef {{ label: string, do: (doc: any) => void, undo: (doc: any) => void, mergeKey?: string }} Command
 * @typedef {{ x: number, y: number }} Point
 */

/**
 * Finds an element by reference, or null.
 * @param {any} doc
 * @param {ElementRef} ref
 * @returns {any | null}
 */
export function resolve(doc, ref) {
  const root = doc.documentElement;
  if (typeof ref === 'object' && ref !== null && 'layer' in ref) {
    for (const el of walkElements(root)) {
      if (el.getAttribute('data-layer') === ref.layer) return el;
    }
    return null;
  }
  for (const el of walkElements(root)) {
    if (el.getAttribute('id') === ref) return el;
  }
  return null;
}

/** @param {any} doc @param {ElementRef} ref @returns {any} the element, or throws */
function mustResolve(doc, ref) {
  const el = resolve(doc, ref);
  if (!el) throw new Error(`element not found: ${typeof ref === 'string' ? ref : ref.layer}`);
  return el;
}

/**
 * @param {Point[]} points
 * @returns {string}
 */
export function formatPoints(points) {
  return points.map((p) => `${formatNumber(p.x)},${formatNumber(p.y)}`).join(' ');
}

/** @param {any} el @returns {Point[]} */
export function getPoints(el) {
  return parsePoints(el.getAttribute('points'));
}

/**
 * Generic attribute change. Values are strings; `null` removes the attribute.
 * @param {any} doc
 * @param {ElementRef} ref
 * @param {Record<string, string | null>} changes
 * @param {string} label
 * @returns {Command}
 */
export function setAttributesCommand(doc, ref, changes, label) {
  const el = mustResolve(doc, ref);
  const prev = {};
  for (const name of Object.keys(changes)) {
    prev[name] = el.hasAttribute(name) ? el.getAttribute(name) : null;
  }
  const apply = (values) => (target) => {
    const node = mustResolve(target, ref);
    for (const [name, value] of Object.entries(values)) {
      if (value === null) node.removeAttribute(name);
      else node.setAttribute(name, value);
    }
  };
  return { label, do: apply(changes), undo: apply(prev) };
}

/**
 * Replaces the points of a polygon or polyline.
 * @param {any} doc
 * @param {ElementRef} ref
 * @param {Point[]} points
 * @param {string} label
 * @param {string} [mergeKey]
 * @returns {Command}
 */
export function setPointsCommand(doc, ref, points, label, mergeKey) {
  const prev = mustResolve(doc, ref).getAttribute('points');
  const next = formatPoints(points);
  const apply = (value) => (target) => mustResolve(target, ref).setAttribute('points', value);
  return { label, mergeKey, do: apply(next), undo: apply(prev) };
}

/**
 * Moves one vertex of a polygon.
 * @param {any} doc
 * @param {ElementRef} ref
 * @param {number} index
 * @param {Point} to
 * @param {string} [mergeKey]
 */
export function moveVertexCommand(doc, ref, index, to, mergeKey) {
  const points = getPoints(mustResolve(doc, ref));
  assertIndex(points, index);
  points[index] = { x: to.x, y: to.y };
  return setPointsCommand(doc, ref, points, 'Siirrä kärkeä', mergeKey);
}

/**
 * Inserts a vertex on edge `edgeIndex` (edge i runs from point i to i+1; the
 * last edge wraps to point 0). The new point goes between the edge's ends.
 * @param {any} doc
 * @param {ElementRef} ref
 * @param {number} edgeIndex
 * @param {Point} at
 */
export function insertVertexCommand(doc, ref, edgeIndex, at) {
  const points = getPoints(mustResolve(doc, ref));
  assertIndex(points, edgeIndex);
  const insertAt = edgeIndex + 1;
  points.splice(insertAt, 0, { x: at.x, y: at.y });
  return setPointsCommand(doc, ref, points, 'Lisää kärki');
}

/**
 * Deletes a vertex. A polygon keeps at least three points.
 * @param {any} doc
 * @param {ElementRef} ref
 * @param {number} index
 */
export function deleteVertexCommand(doc, ref, index) {
  const points = getPoints(mustResolve(doc, ref));
  assertIndex(points, index);
  if (points.length <= MIN_POLYGON_POINTS) {
    throw new Error(`a polygon needs at least ${MIN_POLYGON_POINTS} points`);
  }
  points.splice(index, 1);
  return setPointsCommand(doc, ref, points, 'Poista kärki');
}

/**
 * Moves a whole element by (dx, dy) vector units. Handles polygon, polyline,
 * circle and path (absolute coordinates shift; relative ones do not change).
 * @param {any} doc
 * @param {ElementRef} ref
 * @param {number} dx
 * @param {number} dy
 * @param {string} [mergeKey]
 * @returns {Command}
 */
export function moveElementCommand(doc, ref, dx, dy, mergeKey) {
  const el = mustResolve(doc, ref);
  const name = el.nodeName;
  if (name === 'polygon' || name === 'polyline') {
    const points = getPoints(el).map((p) => ({ x: p.x + dx, y: p.y + dy }));
    return setPointsCommand(doc, ref, points, 'Siirrä aluetta', mergeKey);
  }
  if (name === 'circle') {
    const cx = Number(el.getAttribute('cx')) + dx;
    const cy = Number(el.getAttribute('cy')) + dy;
    return setAttributesCommand(
      doc,
      ref,
      { cx: formatNumber(cx), cy: formatNumber(cy) },
      'Siirrä ympyrää',
    );
  }
  if (name === 'path') {
    const d = el.getAttribute('d');
    return setAttributesCommand(doc, ref, { d: translatePath(d, dx, dy) }, 'Siirrä polkua');
  }
  throw new Error(`cannot move <${name}>`);
}

/**
 * Deletes an element; undo puts it back where it was.
 * @param {any} doc
 * @param {ElementRef} ref
 * @returns {Command}
 */
export function removeElementCommand(doc, ref) {
  const el = mustResolve(doc, ref);
  const parent = el.parentNode;
  const next = el.nextSibling;
  return {
    label: 'Poista',
    do() {
      parent.removeChild(el);
    },
    undo() {
      parent.insertBefore(el, next);
    },
  };
}

/**
 * Creates a section polygon in the `sections` layer. The id is `s-<label>`,
 * with a numeric suffix when it is taken.
 *
 * @param {any} doc
 * @param {{ label: string, points: Point[] }} section
 * @returns {Command}
 */
export function createSectionCommand(doc, { label, points }) {
  const trimmed = String(label ?? '').trim();
  if (!trimmed) throw new Error('section label is required');
  if (points.length < MIN_POLYGON_POINTS) {
    throw new Error(`a section needs at least ${MIN_POLYGON_POINTS} points`);
  }
  const id = uniqueId(doc, `s-${trimmed}`);
  let node = null;
  const layerRef = { layer: 'sections' };
  return {
    label: 'Lisää osasto',
    do(target) {
      const layer = mustResolve(target, layerRef);
      if (!node) {
        node = target.createElementNS(SVG_NAMESPACE, 'polygon');
        node.setAttribute('id', id);
        node.setAttribute('data-kind', 'section');
        node.setAttribute('data-section', trimmed);
        node.setAttribute('points', formatPoints(points));
      }
      layer.appendChild(node);
    },
    undo(target) {
      if (node && node.parentNode) node.parentNode.removeChild(node);
      void target;
    },
  };
}

/**
 * Replaces a `path` element with a `polygon` of the same id and data
 * attributes. Curves are flattened within `tolerance` vector units.
 *
 * @param {any} doc
 * @param {string} id
 * @param {number} [tolerance]
 * @returns {Command & { approximate: boolean }}
 */
export function convertPathToPolygonCommand(doc, id, tolerance = DEFAULT_CONVERT_TOLERANCE) {
  const el = mustResolve(doc, id);
  if (el.nodeName !== 'path') throw new Error(`<${el.nodeName}> is not a path`);
  const { points, approximate } = pathToPolygon(el.getAttribute('d'), tolerance);
  if (points.length < MIN_POLYGON_POINTS) throw new Error('the path has too few points');
  const polygon = el.ownerDocument.createElementNS(SVG_NAMESPACE, 'polygon');
  for (const name of attributeNames(el)) {
    if (name === 'd') continue;
    polygon.setAttribute(name, el.getAttribute(name));
  }
  polygon.setAttribute('points', formatPoints(points));
  const parent = el.parentNode;
  return {
    label: 'Muuta monikulmioksi',
    approximate,
    do() {
      parent.replaceChild(polygon, el);
    },
    undo() {
      parent.replaceChild(el, polygon);
    },
  };
}

/**
 * Flattens path data to one polygon. Arcs are approximated by their end point.
 * Only the first subpath is kept (`approximate` is true when arcs were
 * simplified or more subpaths were dropped).
 *
 * @param {string | null} d
 * @param {number} tolerance
 * @returns {{ points: Point[], approximate: boolean }}
 */
export function pathToPolygon(d, tolerance = DEFAULT_CONVERT_TOLERANCE) {
  if (!(tolerance > 0)) throw new Error('tolerance must be positive');
  const commands = parsePathCommands(d);
  const points = [];
  let approximate = false;
  let cur = { x: 0, y: 0 };
  let start = { x: 0, y: 0 };
  let lastCtrl = null;
  let subpaths = 0;

  const push = (p) => {
    points.push({ x: p.x, y: p.y });
  };

  for (const { cmd, args } of commands) {
    const rel = cmd === cmd.toLowerCase();
    const up = cmd.toUpperCase();
    const at = (i) =>
      rel ? { x: cur.x + args[i], y: cur.y + args[i + 1] } : { x: args[i], y: args[i + 1] };

    if (up === 'M') {
      subpaths += 1;
      if (subpaths > 1) {
        approximate = true;
        break;
      }
      cur = at(0);
      start = cur;
      push(cur);
      for (let i = 2; i + 1 < args.length; i += 2) {
        cur = rel ? { x: cur.x + args[i], y: cur.y + args[i + 1] } : { x: args[i], y: args[i + 1] };
        push(cur);
      }
      lastCtrl = null;
    } else if (up === 'L' || up === 'T') {
      if (up === 'T') approximate = true;
      for (let i = 0; i + 1 < args.length; i += 2) {
        cur = at(i);
        push(cur);
      }
      lastCtrl = null;
    } else if (up === 'H') {
      for (const a of args) {
        cur = rel ? { x: cur.x + a, y: cur.y } : { x: a, y: cur.y };
        push(cur);
      }
      lastCtrl = null;
    } else if (up === 'V') {
      for (const a of args) {
        cur = rel ? { x: cur.x, y: cur.y + a } : { x: cur.x, y: a };
        push(cur);
      }
      lastCtrl = null;
    } else if (up === 'C' || up === 'S') {
      for (let i = 0; i + 1 < args.length;) {
        let c1;
        if (up === 'C') {
          c1 = at(i);
          i += 2;
        } else {
          c1 = lastCtrl ? { x: 2 * cur.x - lastCtrl.x, y: 2 * cur.y - lastCtrl.y } : { ...cur };
        }
        const c2 = at(i);
        const end = at(i + 2);
        i += 4;
        flattenCubic(cur, c1, c2, end, tolerance).forEach(push);
        cur = end;
        lastCtrl = c2;
      }
    } else if (up === 'Q') {
      for (let i = 0; i + 3 < args.length; i += 4) {
        const c = at(i);
        const end = at(i + 2);
        flattenQuadratic(cur, c, end, tolerance).forEach(push);
        cur = end;
        lastCtrl = c;
      }
    } else if (up === 'A') {
      approximate = true;
      for (let i = 0; i + 6 < args.length; i += 7) {
        cur = at(i + 5);
        push(cur);
      }
      lastCtrl = null;
    } else if (up === 'Z') {
      cur = start;
      lastCtrl = null;
    }
  }

  // Drop a closing point that repeats the first one.
  if (points.length > 1) {
    const first = points[0];
    const last = points[points.length - 1];
    if (first.x === last.x && first.y === last.y) points.pop();
  }
  return { points, approximate };
}

/**
 * Chord flattening with a deviation bound: n chords deviate from a cubic by at
 * most M / (8 n²), where M = 6 · max(|P0-2P1+P2|, |P1-2P2+P3|).
 */
function flattenCubic(p0, p1, p2, p3, tolerance) {
  const m = 6 * Math.max(dist2(p0, p1, p2), dist2(p1, p2, p3));
  const n = clampSegments(Math.ceil(Math.sqrt(m / (8 * tolerance))));
  const out = [];
  for (let k = 1; k <= n; k++) {
    const t = k / n;
    const u = 1 - t;
    out.push({
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    });
  }
  return out;
}

/** Quadratic: M = 2 · |P0-2P1+P2|, deviation M / (8 n²). */
function flattenQuadratic(p0, p1, p2, tolerance) {
  const m = 2 * dist2(p0, p1, p2);
  const n = clampSegments(Math.ceil(Math.sqrt(m / (8 * tolerance))));
  const out = [];
  for (let k = 1; k <= n; k++) {
    const t = k / n;
    const u = 1 - t;
    out.push({
      x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
      y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
    });
  }
  return out;
}

/** Magnitude of the second difference P0 - 2P1 + P2. */
function dist2(p0, p1, p2) {
  return Math.hypot(p0.x - 2 * p1.x + p2.x, p0.y - 2 * p1.y + p2.y);
}

function clampSegments(n) {
  return Math.min(256, Math.max(2, Number.isFinite(n) ? n : 2));
}

/**
 * Translates path data. Absolute coordinates move; relative ones are offsets
 * and stay. The first command is treated as absolute, as the SVG spec does
 * for the leading moveto.
 *
 * @param {string | null} d
 * @param {number} dx
 * @param {number} dy
 * @returns {string}
 */
export function translatePath(d, dx, dy) {
  const commands = parsePathCommands(d);
  return commands
    .map(({ cmd, args }, index) => {
      const rel = cmd === cmd.toLowerCase() && index > 0;
      const up = cmd.toUpperCase();
      const shifted = args.map((value, i) => {
        if (rel) return value;
        if (up === 'H') return value + dx;
        if (up === 'V') return value + dy;
        if (up === 'A') {
          if (i === 5) return value + dx;
          if (i === 6) return value + dy;
          return value;
        }
        if (up === 'Z') return value;
        return i % 2 === 0 ? value + dx : value + dy;
      });
      const body = shifted.map((v) => formatNumber(v)).join(' ');
      return body.length > 0 ? `${cmd}${body}` : cmd;
    })
    .join('');
}

/**
 * Sets the attributes of the background layer (dx, dy, scale, opacity, asset).
 * @param {any} doc
 * @param {Record<string, string | null>} changes attribute names are `data-*`
 * @returns {Command}
 */
export function setBackgroundCommand(doc, changes) {
  return setAttributesCommand(doc, { layer: 'background' }, changes, 'Taustakuva');
}

/**
 * @param {any} doc
 * @param {string} base
 * @returns {string} an id not present in the document
 */
export function uniqueId(doc, base) {
  const taken = new Set();
  for (const el of walkElements(doc.documentElement)) {
    const id = el.getAttribute('id');
    if (id) taken.add(id);
  }
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/**
 * Snaps vertices of `<polygon>` elements of `kind` ('section' or 'line') that
 * are within `threshold` vector units of another polygon's vertex or edge,
 * aligning corners cleanly to eliminate small manual overlaps/gaps.
 *
 * @param {any} doc
 * @param {{ kind: 'section' | 'line', threshold: number }} options
 */
export function snapNearbyCornersCommand(doc, { kind, threshold }) {
  if (!Number.isFinite(threshold) || threshold <= 0) {
    throw new Error('threshold must be a positive number');
  }
  const polys = [];
  for (const el of walkElements(doc.documentElement)) {
    if (el.getAttribute('data-kind') !== kind || el.nodeName !== 'polygon') continue;
    const id = el.getAttribute('id');
    const pts = getPoints(el);
    if (id && pts.length >= 3) polys.push({ id, pts });
  }

  const closestOnSeg = (p, a, b) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 <= 1e-9) return { x: a.x, y: a.y };
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    return { x: a.x + t * dx, y: a.y + t * dy };
  };

  const edits = [];
  for (let i = 0; i < polys.length; i++) {
    const cur = polys[i];
    const nextPts = cur.pts.map((p) => ({ ...p }));
    let changed = false;

    for (let vi = 0; vi < nextPts.length; vi++) {
      const p = nextPts[vi];
      let best = null;
      let bestDist = threshold;

      // Pass 1: snap to a nearby vertex of an earlier/other polygon.
      for (let j = 0; j < polys.length; j++) {
        if (i === j) continue;
        // Prefer earlier polygons as anchors so pairs converge to one shared corner.
        const otherPts =
          j < i
            ? (edits.find((e) => e.id === polys[j].id)?.afterPts ?? polys[j].pts)
            : polys[j].pts;
        for (const q of otherPts) {
          const d = Math.hypot(p.x - q.x, p.y - q.y);
          if (d <= bestDist) {
            bestDist = d;
            best = { x: q.x, y: q.y };
          }
        }
      }

      // Pass 2: if no vertex was within threshold, snap to a nearby edge.
      if (!best) {
        bestDist = threshold;
        for (let j = 0; j < polys.length; j++) {
          if (i === j) continue;
          const otherPts =
            j < i
              ? (edits.find((e) => e.id === polys[j].id)?.afterPts ?? polys[j].pts)
              : polys[j].pts;
          for (let ei = 0; ei < otherPts.length; ei++) {
            const proj = closestOnSeg(p, otherPts[ei], otherPts[(ei + 1) % otherPts.length]);
            const d = Math.hypot(p.x - proj.x, p.y - proj.y);
            if (d <= bestDist) {
              bestDist = d;
              best = {
                x: Math.round(proj.x * 100) / 100,
                y: Math.round(proj.y * 100) / 100,
              };
            }
          }
        }
      }

      if (best && (Math.abs(best.x - p.x) > 1e-6 || Math.abs(best.y - p.y) > 1e-6)) {
        nextPts[vi] = best;
        changed = true;
      }
    }

    if (changed) {
      edits.push({
        id: cur.id,
        before: formatPoints(cur.pts),
        after: formatPoints(nextPts),
        afterPts: nextPts,
      });
    }
  }

  return {
    changedCount: edits.length,
    label: kind === 'section' ? 'Kohdista osastot' : 'Kohdista rivit',
    do(target) {
      for (const e of edits) {
        resolve(target, e.id)?.setAttribute('points', e.after);
      }
    },
    undo(target) {
      for (const e of edits) {
        resolve(target, e.id)?.setAttribute('points', e.before);
      }
    },
  };
}

/** Layer kinds the editor may change through the layers panel. */
export const EDITABLE_LAYERS = LAYER_KINDS;

function assertIndex(points, index) {
  if (!Number.isInteger(index) || index < 0 || index >= points.length) {
    throw new Error(`vertex index out of range: ${index}`);
  }
}

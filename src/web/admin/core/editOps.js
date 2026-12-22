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
import {
  CURVES_ATTRIBUTE,
  POINTS_ATTRIBUTE,
  formatClosedShapePath,
  getClosedShapePoints,
  parseCurveEdges,
  serializeCurveEdges,
  serializePoints,
} from '../../../shared/svg/curves.js';
import { getPathPoints } from './geometry.js';
import { edgeMidpoint } from '../../../shared/svg/geometry.js';
import { chooseRowEnds, isUsableRowEnds } from '../../../shared/svg/rowEnds.js';

import {
  formatRoadCenterline,
  parseRoadEdgeCurves,
  parseRoadProfile,
  serializeRoadEdgeCurves,
  serializeRoadProfile,
} from '../../../shared/svg/roadGeometry.js';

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
  if (el.nodeName === 'polygon' || el.nodeName === 'polyline') {
    return parsePoints(el.getAttribute('points'));
  }
  return getClosedShapePoints(el);
}

/**
 * Generic attribute change. Values are strings; `null` removes the attribute.
 * @param {any} doc
 * @param {ElementRef} ref
 * @param {Record<string, string | null>} changes
 * @param {string} label
 * @returns {Command}
 */
export function setAttributesCommand(doc, ref, changes, label, mergeKey) {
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
  return { label, mergeKey, do: apply(changes), undo: apply(prev) };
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
  const element = mustResolve(doc, ref);
  if (element.nodeName !== 'path' || !element.hasAttribute(POINTS_ATTRIBUTE)) {
    const prev = element.getAttribute('points');
    const next = formatPoints(points);
    const apply = (value) => (target) => mustResolve(target, ref).setAttribute('points', value);
    return { label, mergeKey, do: apply(next), undo: apply(prev) };
  }
  const edges = parseCurveEdges(element, points.length);
  return setClosedShapeCommand(doc, ref, points, edges, label, mergeKey);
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
  const element = mustResolve(doc, ref);
  const points = getPoints(element);
  assertIndex(points, edgeIndex);
  const insertAt = edgeIndex + 1;
  points.splice(insertAt, 0, { x: at.x, y: at.y });
  if (element.nodeName === 'path' && element.hasAttribute(POINTS_ATTRIBUTE)) {
    const edges = parseCurveEdges(element, points.length - 1);
    edges[edgeIndex] = null;
    edges.splice(insertAt, 0, null);
    return setClosedShapeCommand(doc, ref, points, edges, 'Lisää kärki');
  }
  return withRowEdgeRemap(
    doc,
    ref,
    setPointsCommand(doc, ref, points, 'Lisää kärki'),
    (edge) => (edge <= edgeIndex ? edge : edge + 1),
    points,
  );
}

const ROW_EDGE_ATTRIBUTES = ['data-start', 'data-end', 'data-headstone-edge', 'data-entry-edge'];

/**
 * Keeps the row edge indices of a polygon pointing at the same edges after a
 * vertex is inserted or deleted. Other shapes pass through unchanged.
 * `mapEdge(index)` gives the new index of an old edge; `newCount` is the new
 * point count, used to fall back to a valid start/end pair.
 */
function withRowEdgeRemap(doc, ref, base, mapEdge, newPoints) {
  const element = mustResolve(doc, ref);
  const kind = element.getAttribute('data-kind');
  if ((kind !== 'line' && kind !== 'row') || element.nodeName !== 'polygon') return base;
  const changes = {};
  for (const name of ROW_EDGE_ATTRIBUTES) {
    const value = element.getAttribute(name);
    if (value === null || !/^\d+$/.test(value)) continue;
    changes[name] = String(mapEdge(Number(value)));
  }
  const start = Number(changes['data-start'] ?? element.getAttribute('data-start'));
  const end = Number(changes['data-end'] ?? element.getAttribute('data-end'));
  if (!isUsableRowEnds(newPoints, start, end)) {
    // The remapped pair is not usable: take the ends from the new shape, oriented
    // so that the new start lies nearer the old start.
    const oldPoints = getPoints(element);
    const oldStartIndex = Number(element.getAttribute('data-start'));
    const ends = chooseRowEnds(newPoints);
    let chosen = ends;
    if (
      oldPoints.length >= 3 &&
      Number.isInteger(oldStartIndex) &&
      oldStartIndex < oldPoints.length
    ) {
      const anchor = edgeMidpoint(oldPoints, oldStartIndex);
      const distance = (edge) => {
        const m = edgeMidpoint(newPoints, edge);
        return Math.hypot(m.x - anchor.x, m.y - anchor.y);
      };
      if (distance(ends.end) < distance(ends.start)) chosen = { start: ends.end, end: ends.start };
    }
    changes['data-start'] = String(chosen.start);
    changes['data-end'] = String(chosen.end);
    changes['data-ends'] = 'shape';
  }
  const rowAttrs = setAttributesCommand(doc, ref, changes, base.label);
  return {
    label: base.label,
    mergeKey: base.mergeKey,
    do(target) {
      base.do(target);
      rowAttrs.do(target);
    },
    undo(target) {
      rowAttrs.undo(target);
      base.undo(target);
    },
  };
}

/**
 * Deletes a vertex. A polygon keeps at least three points.
 * @param {any} doc
 * @param {ElementRef} ref
 * @param {number} index
 */
export function deleteVertexCommand(doc, ref, index) {
  const element = mustResolve(doc, ref);
  const points = getPoints(element);
  assertIndex(points, index);
  if (points.length <= MIN_POLYGON_POINTS) {
    throw new Error(`a polygon needs at least ${MIN_POLYGON_POINTS} points`);
  }
  points.splice(index, 1);
  if (element.nodeName === 'path' && element.hasAttribute(POINTS_ATTRIBUTE)) {
    const edges = parseCurveEdges(element, points.length + 1);
    edges.splice(index, 1);
    if (edges.length) edges[(index + edges.length - 1) % edges.length] = null;
    return setClosedShapeCommand(doc, ref, points, edges, 'Poista kärki');
  }
  const newCount = points.length;
  return withRowEdgeRemap(
    doc,
    ref,
    setPointsCommand(doc, ref, points, 'Poista kärki'),
    (edge) => {
      if (edge === index) return (index - 1 + newCount) % newCount;
      return edge > index ? edge - 1 : edge;
    },
    points,
  );
}

/**
 * Sets a cubic curve on one closed polygon edge. The first edit converts a
 * polygon to an equivalent path; undo restores its original element type.
 */
export function setCurveEdgeCommand(
  doc,
  ref,
  edgeIndex,
  curve,
  label = 'Muuta käyräksi',
  mergeKey,
) {
  const element = mustResolve(doc, ref);
  const points = getPoints(element);
  assertIndex(points, edgeIndex);
  const edges = parseCurveEdges(element, points.length);
  edges[edgeIndex] = curve;
  return setClosedShapeCommand(doc, ref, points, edges, label, mergeKey);
}

function setClosedShapeCommand(doc, ref, points, edges, label, mergeKey) {
  const element = mustResolve(doc, ref);
  const before = elementSnapshot(element);
  const after = { ...before };
  after.nodeName = 'path';
  after.attributes = { ...before.attributes };
  delete after.attributes.points;
  after.attributes[POINTS_ATTRIBUTE] = serializePoints(points);
  after.attributes[CURVES_ATTRIBUTE] = serializeCurveEdges(edges);
  after.attributes.d = formatClosedShapePath(points, edges);
  return {
    label,
    mergeKey,
    do(target) {
      replaceElementSnapshot(target, ref, after);
    },
    undo(target) {
      replaceElementSnapshot(target, ref, before);
    },
  };
}

function elementSnapshot(element) {
  const attributes = {};
  for (const name of attributeNames(element)) attributes[name] = element.getAttribute(name);
  return { nodeName: element.nodeName, attributes };
}

function replaceElementSnapshot(doc, ref, snapshot) {
  const current = mustResolve(doc, ref);
  const replacement = doc.createElementNS(SVG_NAMESPACE, snapshot.nodeName);
  for (const [name, value] of Object.entries(snapshot.attributes)) {
    replacement.setAttribute(name, value);
  }
  current.parentNode.replaceChild(replacement, current);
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
    const changes = { d: translatePath(d, dx, dy) };
    const shapePoints = getClosedShapePoints(el);
    if (shapePoints.length) {
      changes[POINTS_ATTRIBUTE] = serializePoints(
        shapePoints.map((point) => ({ x: point.x + dx, y: point.y + dy })),
      );
      changes[CURVES_ATTRIBUTE] = serializeCurveEdges(
        parseCurveEdges(el, shapePoints.length).map((curve) =>
          curve
            ? {
                c1: { x: curve.c1.x + dx, y: curve.c1.y + dy },
                c2: { x: curve.c2.x + dx, y: curve.c2.y + dy },
              }
            : null,
        ),
      );
    }
    const profileRaw = el.getAttribute('data-road-profile');
    if (profileRaw) {
      try {
        changes['data-road-profile'] = JSON.stringify(
          JSON.parse(profileRaw).map((point) => ({
            ...point,
            x: Number(point.x) + dx,
            y: Number(point.y) + dy,
          })),
        );
      } catch {
        // Validation reports malformed metadata independently.
      }
    }
    const roadCurvesRaw = el.getAttribute('data-road-edge-curves');
    if (roadCurvesRaw) {
      try {
        const roadCurves = JSON.parse(roadCurvesRaw);
        const translate = (curve) =>
          curve
            ? {
                c1: { x: Number(curve.c1.x) + dx, y: Number(curve.c1.y) + dy },
                c2: { x: Number(curve.c2.x) + dx, y: Number(curve.c2.y) + dy },
              }
            : null;
        changes['data-road-edge-curves'] = JSON.stringify({
          left: roadCurves.left.map(translate),
          right: roadCurves.right.map(translate),
        });
      } catch {
        // Validation reports malformed metadata independently.
      }
    }
    return setAttributesCommand(doc, ref, changes, 'Siirrä polkua', mergeKey);
  }
  throw new Error(`cannot move <${name}>`);
}

/**
 * Splits a road or pathway at an internal center point into two independent
 * elements. The split point remains present as the first/last point of both
 * parts, so the resulting objects overlap at that sticky junction.
 */
export function splitRoadAtCenterPointCommand(doc, ref, index) {
  const original = mustResolve(doc, ref);
  const kind = original.getAttribute('data-kind');
  if (!['road', 'pathway'].includes(kind)) {
    throw new Error('select a road or pathway to split');
  }
  const points = getPathPoints(original);
  if (!Number.isInteger(index) || index <= 0 || index >= points.length - 1) {
    throw new Error('choose an internal road center point');
  }

  const profile = parseRoadProfile(original, points);
  const curves = parseRoadEdgeCurves(original, points.length - 1);
  const leftPoints = points.slice(0, index + 1);
  const rightPoints = points.slice(index);
  const leftProfile = profile.slice(0, index + 1);
  const rightProfile = profile.slice(index);
  const leftCurves = {
    left: curves.left.slice(0, index),
    right: curves.right.slice(0, index),
  };
  const rightCurves = {
    left: curves.left.slice(index),
    right: curves.right.slice(index),
  };
  const previousGeometry = {
    d: original.getAttribute('d'),
    profile: original.getAttribute('data-road-profile'),
    edgeCurves: original.getAttribute('data-road-edge-curves'),
  };

  const layerName = kind === 'pathway' ? 'pathways' : 'roads';
  const prefix = kind === 'pathway' ? 'p-' : 'r-';
  const layer = [...walkElements(doc.documentElement)].find(
    (node) => node.nodeName === 'g' && node.getAttribute('data-layer') === layerName,
  );
  if (!layer) throw new Error(`${layerName} layer not found`);

  let maxId = 0;
  for (const node of walkElements(layer)) {
    if (node === layer) continue;
    const numericId = Number(node.getAttribute('data-id'));
    if (Number.isInteger(numericId) && numericId > maxId) maxId = numericId;
  }
  const nextId = maxId + 1;
  const newRef = newElementId(doc, `${prefix}${nextId}`);

  let created = null;
  const applyLeft = (target) => {
    const node = resolve(target, ref);
    if (!node) return;
    node.setAttribute('d', formatRoadCenterline(leftPoints));
    node.setAttribute('data-road-profile', serializeRoadProfile(leftProfile));
    node.setAttribute('data-road-edge-curves', serializeRoadEdgeCurves(leftCurves));
  };
  const applyRight = (target) => {
    if (!created) created = target.createElementNS(SVG_NAMESPACE, 'path');
    for (const name of attributeNames(original)) {
      if (
        name !== 'id' &&
        name !== 'd' &&
        name !== 'data-id' &&
        name !== 'data-road-profile' &&
        name !== 'data-road-edge-curves'
      ) {
        created.setAttribute(name, original.getAttribute(name));
      }
    }
    created.setAttribute('id', newRef);
    created.setAttribute('data-id', String(nextId));
    created.setAttribute('d', formatRoadCenterline(rightPoints));
    created.setAttribute('data-road-profile', serializeRoadProfile(rightProfile));
    created.setAttribute('data-road-edge-curves', serializeRoadEdgeCurves(rightCurves));
    const targetLayer = [...walkElements(target.documentElement)].find(
      (node) => node.nodeName === 'g' && node.getAttribute('data-layer') === layerName,
    );
    if (targetLayer && !created.parentNode) targetLayer.appendChild(created);
  };

  return {
    label: 'Jaa tie',
    do(target) {
      applyLeft(target);
      applyRight(target);
    },
    undo(target) {
      const node = resolve(target, ref);
      if (node) {
        node.setAttribute('d', previousGeometry.d);
        if (previousGeometry.profile == null) node.removeAttribute('data-road-profile');
        else node.setAttribute('data-road-profile', previousGeometry.profile);
        if (previousGeometry.edgeCurves == null) node.removeAttribute('data-road-edge-curves');
        else node.setAttribute('data-road-edge-curves', previousGeometry.edgeCurves);
      }
      const right = resolve(target, newRef);
      if (right?.parentNode) right.parentNode.removeChild(right);
      created = null;
    },
  };
}

/**
 * Translates multiple elements together as one undoable (and mergeable) group command.
 * @param {any} doc
 * @param {ElementRef[]} refs
 * @param {number} dx
 * @param {number} dy
 * @param {string} [mergeKey]
 * @returns {Command}
 */
export function moveElementsCommand(doc, refs, dx, dy, mergeKey) {
  const cmds = refs.map((ref) => moveElementCommand(doc, ref, dx, dy, mergeKey));
  return {
    label: 'Siirrä ryhmää',
    mergeKey,
    do(d) {
      for (const c of cmds) c.do(d);
    },
    undo(d) {
      for (let i = cmds.length - 1; i >= 0; i--) cmds[i].undo(d);
    },
    merge(next) {
      if (!mergeKey || next.mergeKey !== mergeKey || !next._groupCmds) return false;
      if (next._groupCmds.length !== cmds.length) return false;
      for (let i = 0; i < cmds.length; i++) {
        if (!cmds[i].merge || !cmds[i].merge(next._groupCmds[i])) return false;
      }
      return true;
    },
    _groupCmds: cmds,
  };
}

/**
 * Puts `node` back before `next` when `next` is still a child of `parent`; when it
 * was removed meanwhile (for example by another editor's merge), appends instead.
 * Undo uses this, so a stored sibling that has gone never breaks the undo.
 */
export function insertBeforeOrAppend(parent, node, next) {
  if (next && next.parentNode === parent) parent.insertBefore(node, next);
  else parent.appendChild(node);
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
      insertBeforeOrAppend(parent, el, next);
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
  const id = newElementId(doc, `s-${trimmed}`);
  let node = null;
  const layerRef = { layer: 'sections' };
  return {
    id,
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

/** Attributes that place a background item on the map (position and size). */
export const BG_PLACEMENT_ATTRS = ['data-dx', 'data-dy', 'data-scale'];

/**
 * Thrown when a placement change is asked for while the background's move lock
 * is on. The lock is lifted by the user first; no edit path may skip it.
 */
export class BackgroundMoveLockedError extends Error {
  constructor() {
    super('The background is move-locked');
    this.name = 'BackgroundMoveLockedError';
  }
}

const BG_ITEM_ATTRS = [
  'data-name',
  'data-asset',
  'data-tileset',
  'data-dx',
  'data-dy',
  'data-scale',
  'data-opacity',
  'data-visible-default',
];

function childBackgroundGroups(bgLayer) {
  const list = [];
  for (const child of Array.from(bgLayer.childNodes ?? [])) {
    if (child.nodeType === 1 && child.nodeName === 'g') list.push(child);
  }
  return list;
}

/**
 * Lists all background items in bottom-to-top render order. Supports both the
 * legacy single-layer attributes on `<g data-layer="background">` and the
 * multi-layer child `<g>` group format.
 *
 * @param {any} doc
 * @returns {Array<{ id: string | null, name: string, asset: string | null, tileset: string | null, dx: number, dy: number, scale: number, opacity: number, visible: boolean, isLegacy: boolean }>}
 */
export function listBackgroundItems(doc) {
  const bgLayer = doc ? resolve(doc, { layer: 'background' }) : null;
  if (!bgLayer) return [];
  const children = childBackgroundGroups(bgLayer);
  if (children.length > 0) {
    return children.map((el) => ({
      id: el.getAttribute('id'),
      name: el.getAttribute('data-name') ?? '',
      asset: el.getAttribute('data-asset'),
      tileset: el.getAttribute('data-tileset'),
      dx: Number(el.getAttribute('data-dx') ?? 0),
      dy: Number(el.getAttribute('data-dy') ?? 0),
      scale: Number(el.getAttribute('data-scale') ?? 1),
      opacity: Number(el.getAttribute('data-opacity') ?? 0.6),
      visible: el.getAttribute('data-visible-default') !== 'false',
      isLegacy: false,
    }));
  }
  const asset = bgLayer.getAttribute('data-asset');
  const tileset = bgLayer.getAttribute('data-tileset');
  if (!asset && !tileset) return [];
  return [
    {
      id: null,
      name: bgLayer.getAttribute('data-name') ?? '',
      asset,
      tileset,
      dx: Number(bgLayer.getAttribute('data-dx') ?? 0),
      dy: Number(bgLayer.getAttribute('data-dy') ?? 0),
      scale: Number(bgLayer.getAttribute('data-scale') ?? 1),
      opacity: Number(bgLayer.getAttribute('data-opacity') ?? 0.6),
      visible: bgLayer.getAttribute('data-visible-default') !== 'false',
      isLegacy: true,
    },
  ];
}

/**
 * Adds a background image or tileset as a new child `<g>` in the background
 * layer group. If the layer still uses legacy root attributes, migrates them
 * into the first child `<g>` so all layers share one group.
 *
 * @param {any} doc
 * @param {Record<string, string>} attrs
 * @returns {Command & { itemId: string }}
 */
export function addBackgroundItemCommand(doc, attrs) {
  const bgLayer = mustResolve(doc, { layer: 'background' });
  const existingChildren = childBackgroundGroups(bgLayer);
  const needsMigration =
    existingChildren.length === 0 &&
    Boolean(bgLayer.getAttribute('data-asset') || bgLayer.getAttribute('data-tileset'));
  const legacySnapshot = {};
  if (needsMigration) {
    for (const k of BG_ITEM_ATTRS) {
      const v = bgLayer.getAttribute(k);
      if (v !== null) legacySnapshot[k] = v;
    }
  }
  const legacyId = needsMigration ? uniqueId(doc, 'bg') : null;
  const itemId = newElementId(doc, 'bg');
  let migratedNode = null;
  let addedNode = null;

  return {
    label: 'Lisää taustakuva',
    itemId,
    do(target) {
      const layer = mustResolve(target, { layer: 'background' });
      if (needsMigration) {
        if (!migratedNode) {
          migratedNode = target.createElementNS(SVG_NAMESPACE, 'g');
          migratedNode.setAttribute('id', legacyId);
          for (const [k, v] of Object.entries(legacySnapshot)) {
            migratedNode.setAttribute(k, v);
          }
        }
        for (const k of BG_ITEM_ATTRS) {
          if (k !== 'data-visible-default') layer.removeAttribute(k);
        }
        layer.appendChild(migratedNode);
      }
      if (!addedNode) {
        addedNode = target.createElementNS(SVG_NAMESPACE, 'g');
        addedNode.setAttribute('id', itemId);
        for (const [k, v] of Object.entries(attrs)) {
          if (v !== undefined && v !== null) addedNode.setAttribute(k, String(v));
        }
      }
      layer.setAttribute('data-visible-default', 'true');
      layer.appendChild(addedNode);
    },
    undo(target) {
      const layer = mustResolve(target, { layer: 'background' });
      if (addedNode?.parentNode) addedNode.parentNode.removeChild(addedNode);
      if (needsMigration) {
        if (migratedNode?.parentNode) migratedNode.parentNode.removeChild(migratedNode);
        for (const [k, v] of Object.entries(legacySnapshot)) {
          layer.setAttribute(k, v);
        }
      }
    },
  };
}

/**
 * Updates attributes on a specific background item (or the legacy background
 * layer when `itemId` is null).
 *
 * @param {any} doc
 * @param {string | null} itemId
 * @param {Record<string, string | null>} changes
 * @returns {Command}
 */
export function updateBackgroundItemCommand(doc, itemId, changes, mergeKey, options = {}) {
  if (options.moveLocked && Object.keys(changes).some((k) => BG_PLACEMENT_ATTRS.includes(k))) {
    throw new BackgroundMoveLockedError();
  }
  const ref = itemId === null ? { layer: 'background' } : itemId;
  return setAttributesCommand(doc, ref, changes, 'Taustakuva', mergeKey);
}

/**
 * Removes a background item from the background layer group.
 *
 * @param {any} doc
 * @param {string | null} itemId
 * @returns {Command}
 */
export function removeBackgroundItemCommand(doc, itemId) {
  if (itemId === null) {
    const bgLayer = mustResolve(doc, { layer: 'background' });
    const cleared = {};
    for (const k of BG_ITEM_ATTRS) {
      if (k === 'data-visible-default') continue;
      if (bgLayer.getAttribute(k) !== null) cleared[k] = null;
    }
    return setAttributesCommand(doc, { layer: 'background' }, cleared, 'Poista taustakuva');
  }
  const el = mustResolve(doc, itemId);
  const parent = el.parentNode;
  const next = el.nextSibling;
  return {
    label: 'Poista taustakuva',
    do() {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    undo() {
      insertBeforeOrAppend(parent, el, next);
    },
  };
}

/**
 * Moves a child background item up (+1, later in render order / on top) or
 * down (-1, earlier in render order / underneath).
 *
 * @param {any} doc
 * @param {string} itemId
 * @param {-1 | 1} direction
 * @returns {Command | null}
 */
export function reorderBackgroundItemCommand(doc, itemId, direction) {
  const bgLayer = mustResolve(doc, { layer: 'background' });
  const children = childBackgroundGroups(bgLayer);
  const idx = children.findIndex((c) => c.getAttribute('id') === itemId);
  const targetIdx = idx + direction;
  if (idx < 0 || targetIdx < 0 || targetIdx >= children.length) return null;
  const a = children[idx];
  const b = children[targetIdx];
  const swap = (layer) => {
    const cur = childBackgroundGroups(layer);
    const ia = cur.indexOf(a);
    const ib = cur.indexOf(b);
    if (ia < 0 || ib < 0) return;
    if (ia < ib) {
      layer.insertBefore(b, a);
    } else {
      layer.insertBefore(a, b);
    }
  };
  return {
    label: 'Järjestä taustakuvat',
    do(target) {
      swap(mustResolve(target, { layer: 'background' }));
    },
    undo(target) {
      swap(mustResolve(target, { layer: 'background' }));
    },
  };
}

/**
 * Consonants and digits only. Without vowels the random part can never spell a word the
 * server reads as a type (row, grave, line, section, feature).
 */
const ID_CHARS = 'bcdfghjkmnpqrstvwxz23456789';

/** Fills the bytes with random values (the browser's or Node's Web Crypto). */
function cryptoBytes(bytes) {
  return globalThis.crypto.getRandomValues(bytes);
}

/**
 * A new id for a shape a person creates: `base` plus 8 random characters, so two editors
 * who draw at the same moment do not pick the same id. Drawn again if taken. Pass a
 * `random` source in tests (it fills the array it is given).
 *
 * @param {any} doc
 * @param {string} base
 * @param {(bytes: Uint8Array) => Uint8Array} [random]
 * @returns {string}
 */
export function newElementId(doc, base, random = cryptoBytes) {
  const taken = new Set();
  for (const el of walkElements(doc.documentElement)) {
    const id = el.getAttribute('id');
    if (id) taken.add(id);
  }
  for (let attempt = 0; attempt < 100; attempt += 1) {
    let suffix = '';
    // Bytes from 243 up (243 = 27 * 9) are skipped, so every character is equally likely.
    while (suffix.length < 8) {
      for (const byte of random(new Uint8Array(8))) {
        if (byte < 243 && suffix.length < 8) suffix += ID_CHARS[byte % 27];
      }
    }
    const id = `${base}-${suffix}`;
    if (!taken.has(id)) return id;
  }
  throw new Error('could not pick a free id');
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

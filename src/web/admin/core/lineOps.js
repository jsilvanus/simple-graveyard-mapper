/**
 * Line rows, grave points and feature elements for the editor (P7). Like
 * editOps.js, each function reads the document at call time and returns an
 * undoable command. Geometry helpers come from the shared SVG core, so the
 * editor and the validator agree on what a row is.
 */

import {
  centreLine,
  estimatePlace,
  pointInPolygon,
  slicePolygon,
  splitPolygon,
} from '../../../shared/svg/geometry.js';
import { KIND_LAYER, SVG_NAMESPACE } from '../../../shared/svg/schema.js';
import { walkElements } from '../../../shared/svg/xml.js';
import {
  formatPoints,
  getPoints,
  insertBeforeOrAppend,
  resolve,
  setAttributesCommand,
  newElementId,
  uniqueId,
} from './editOps.js';
import {
  chooseRowEnds,
  fourSides,
  isUsableRowEnds,
  oppositeEdge,
  orientRowEnds,
  runsForward,
  storedRowEnds,
} from '../../../shared/svg/rowEnds.js';
import { placeRange } from '../../../shared/svg/placeRange.js';
import { loadGraveWidthsFromRow } from '../../../shared/svg/graveLayout.js';

/** Minimum distance from a grave point to any row edge is not enforced; rows only need edges. */
export const GRAVE_RADIUS = 1;
export const FEATURE_POINT_RADIUS = 1.5;

/**
 * Indices of the two shortest edges of a polygon, as `{ start, end }`. Start
 * and end must be distinct, so a triangle or quadrilateral always gets two.
 *
 * @param {{ x: number, y: number }[]} points
 * @returns {{ start: number, end: number }}
 */
export function shortestEdgePair(points) {
  const n = points.length;
  const lengths = points.map((p, i) => {
    const q = points[(i + 1) % n];
    return { i, len: Math.hypot(q.x - p.x, q.y - p.y) };
  });
  lengths.sort((x, y) => x.len - y.len || x.i - y.i);
  return { start: lengths[0].i, end: lengths[1].i };
}

/**
 * Indices of the two longest edges of a polygon, as `{ start, end }`. Start
 * and end must be distinct, so a triangle or quadrilateral always gets two.
 *
 * @param {{ x: number, y: number }[]} points
 * @returns {{ start: number, end: number }}
 */
export function longestEdgePair(points) {
  const n = points.length;
  const lengths = points.map((p, i) => {
    const q = points[(i + 1) % n];
    return { i, len: Math.hypot(q.x - p.x, q.y - p.y) };
  });
  lengths.sort((x, y) => y.len - x.len || x.i - y.i);
  return { start: lengths[0].i, end: lengths[1].i };
}

/**
 * The ends of a new or split row: chosen from the shape, then oriented along the
 * row axis, so the row starts at its left end (top end when upright) whichever
 * corner the drawing began at. Stored ends are never changed by this.
 */
function rowEndEdges(points) {
  return orientRowEnds(points, chooseRowEnds(points));
}

/**
 * The section label whose polygon contains a point, or null.
 *
 * @param {any} doc
 * @param {{ x: number, y: number }} point
 * @returns {string | null}
 */
export function sectionAt(doc, point) {
  for (const node of walkElements(doc.documentElement)) {
    if (node.getAttribute('data-kind') !== 'section') continue;
    const label = node.getAttribute('data-section');
    if (!label) continue;
    const pts = node.nodeName === 'polygon' ? getPoints(node) : [];
    if (pts.length >= 3 && pointInPolygon(point, pts)) return label;
  }
  return null;
}

/**
 * Inserts one element into a layer, created on first `do` and removed on `undo`.
 * @param {any} doc
 * @param {{ layer: string, tag: string, attrs: Record<string, string>, label: string }} spec
 */
function insertCommand(doc, { layer, tag, attrs, label }) {
  let node = null;
  const layerRef = { layer };
  return {
    label,
    do(target) {
      const parent = resolve(target, layerRef);
      if (!parent) throw new Error(`layer not found: ${layer}`);
      if (!node) {
        node = target.createElementNS(SVG_NAMESPACE, tag);
        for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
      }
      parent.appendChild(node);
    },
    undo() {
      if (node && node.parentNode) node.parentNode.removeChild(node);
    },
  };
}

/**
 * A single row: a polygon in the lines layer with side `single`. The start and
 * end edges are the two shortest edges.
 *
 * @param {any} doc
 * @param {{ section: string, line: number, lineLabel?: string, points: { x: number, y: number }[] }} row
 */
export function createRowCommand(doc, { section, line, lineLabel = '', points }) {
  if (!section) throw new Error('section is required');
  if (!Number.isInteger(line) || line < 1) throw new Error('line must be a positive whole number');
  if (points.length < 3) throw new Error('a row needs at least 3 points');
  const { start, end } = rowEndEdges(points);
  const id = newElementId(doc, `l-${section}-${line}-single`);
  const command = insertCommand(doc, {
    layer: 'lines',
    tag: 'polygon',
    label: 'Lisää rivi',
    attrs: {
      id,
      'data-kind': 'line',
      'data-section': section,
      'data-line': String(line),
      ...(lineLabel ? { 'data-line-label': lineLabel } : {}),
      'data-side': 'single',
      'data-start': String(start),
      'data-ends': 'shape',
      'data-end': String(end),
      'data-entry-edge': String(start),
      'data-headstone-edge': String(end),
      points: formatPoints(points),
    },
  });
  return { ...command, id };
}

/**
 * Allocates a numeric line key while retaining a separately displayed label.
 * Numeric prefixes are preferred when available; otherwise the next unused key
 * is selected.
 *
 * @param {any} doc
 * @param {string} section
 * @param {string} label
 * @returns {number}
 */
export function allocateLineNumber(doc, section, label) {
  const preferred = /^([1-9]\d*)/.exec(label.trim())?.[1];
  const used = new Set();
  for (const node of walkElements(doc.documentElement)) {
    if (node.getAttribute('data-section') !== section) continue;
    const value = Number(node.getAttribute('data-line'));
    if (Number.isInteger(value) && value >= 1) used.add(value);
  }
  let number = preferred ? Number(preferred) : 1;
  while (used.has(number)) number += 1;
  return number;
}

/**
 * Mathematically divides a polygon into `rowCount` parallel single-row polygons,
 * numbered `startLine .. startLine + rowCount - 1`.
 *
 * @param {any} doc
 * @param {{ section: string, startLine: number, rowCount: number, graveCount?: number | null, points: { x: number, y: number }[] }} spec
 */
export function createMultiRowsCommand(
  doc,
  { section, startLine, rowCount, graveCount = null, points, lineLabels = null },
) {
  if (!section) throw new Error('section is required');
  if (!Number.isInteger(startLine) || startLine < 1) {
    throw new Error('line must be a positive whole number');
  }
  if (!Number.isInteger(rowCount) || rowCount < 1 || rowCount > 50) {
    throw new Error('row count must be 1..50');
  }
  const strips = slicePolygon(points, rowCount);
  let nodes = null;
  const layerRef = { layer: 'lines' };
  const ids = strips.map((_, idx) => newElementId(doc, `l-${section}-${startLine + idx}-single`));
  return {
    firstId: ids[0],
    label: `Lisää ${rowCount} riviä`,
    do(target) {
      const parent = resolve(target, layerRef);
      if (!parent) throw new Error('layer not found: lines');
      if (!nodes) {
        nodes = strips.map((strip, idx) => {
          const line = startLine + idx;
          const { start, end } = rowEndEdges(strip);
          const el = target.createElementNS(SVG_NAMESPACE, 'polygon');
          el.setAttribute('id', ids[idx]);
          el.setAttribute('data-kind', 'line');
          el.setAttribute('data-section', section);
          el.setAttribute('data-line', String(line));
          const label = lineLabels?.[idx];
          if (label) el.setAttribute('data-line-label', label);
          el.setAttribute('data-side', 'single');
          el.setAttribute('data-start', String(start));
          el.setAttribute('data-ends', 'shape');
          el.setAttribute('data-end', String(end));
          el.setAttribute('data-entry-edge', String(start));
          el.setAttribute('data-headstone-edge', String(end));
          if (Number.isInteger(graveCount) && graveCount >= 1) {
            el.setAttribute('data-grave-count', String(graveCount));
          }
          el.setAttribute('points', formatPoints(strip));
          return el;
        });
      }
      for (const n of nodes) parent.appendChild(n);
    },
    undo() {
      if (!nodes) return;
      for (const n of nodes) if (n.parentNode) n.parentNode.removeChild(n);
    },
  };
}

/**
 * Replaces an existing row polygon with multiple parallel grave-line polygons.
 * The original grave count is copied to every new row.
 *
 * @param {any} doc
 * @param {string} id
 * @param {number} rowCount
 */
export function splitRowIntoRowsCommand(doc, id, rowCount) {
  const original = resolve(doc, id);
  if (!original || !['line', 'row'].includes(original.getAttribute('data-kind'))) {
    throw new Error('select a line row to split');
  }
  if (original.nodeName !== 'polygon') throw new Error('the row must be a polygon');
  if (!Number.isInteger(rowCount) || rowCount < 2 || rowCount > 50) {
    throw new Error('row count must be 2..50');
  }
  if (original.getAttribute('data-side') !== 'single') {
    throw new Error('only a single row can be split');
  }

  const section = original.getAttribute('data-section');
  const startLine = Number(original.getAttribute('data-line'));
  const originalLabel = original.getAttribute('data-line-label') ?? String(startLine);
  const graveCount = Number(original.getAttribute('data-grave-count'));
  const create = createMultiRowsCommand(doc, {
    section,
    startLine,
    rowCount,
    graveCount: Number.isInteger(graveCount) && graveCount >= 1 ? graveCount : null,
    points: getPoints(original),
    lineLabels: Array.from({ length: rowCount }, (_, index) =>
      duplicateLineLabel(originalLabel, index),
    ),
  });
  let parent = null;
  let nextSibling = null;
  /** @type {Array<{ node: any, line: string, id: string | null }>} */
  let shifted = [];

  return {
    firstId: create.firstId,
    label: `Jaa riviksi ${rowCount}`,
    do(target) {
      const current = resolve(target, id);
      if (!current) throw new Error('row no longer exists');
      shifted = [];
      for (const node of walkElements(target.documentElement)) {
        if (node.getAttribute('data-section') !== section) continue;
        const line = Number(node.getAttribute('data-line'));
        if (!Number.isInteger(line) || line <= startLine) continue;
        const kind = node.getAttribute('data-kind');
        if (kind !== 'line' && kind !== 'row' && kind !== 'grave') continue;
        shifted.push({
          node,
          line: node.getAttribute('data-line'),
          id: node.hasAttribute('id') ? node.getAttribute('id') : null,
        });
      }
      shifted.sort(
        (a, b) =>
          Number(b.node.getAttribute('data-line')) - Number(a.node.getAttribute('data-line')),
      );
      for (const item of shifted) {
        const node = item.node;
        const nextLine = Number(node.getAttribute('data-line')) + rowCount - 1;
        // Only the number moves: the id stays, so another editor's edit to this
        // row still applies to it.
        node.setAttribute('data-line', String(nextLine));
      }
      parent = current.parentNode;
      nextSibling = current.nextSibling;
      parent.removeChild(current);
      create.do(target);
      const first = resolve(target, create.firstId);
      const note = current.getAttribute('data-note');
      if (first && note !== null) first.setAttribute('data-note', note);
    },
    undo(target) {
      create.undo(target);
      for (const { node, line, id } of shifted) {
        node.setAttribute('data-line', line);
        if (id === null) node.removeAttribute('id');
        else node.setAttribute('id', id);
      }
      if (parent) insertBeforeOrAppend(parent, original, nextSibling);
    },
  };
}

function duplicateLineLabel(label, index) {
  if (index === 0) return label;
  if (index === 1) return `${label}-dupl`;
  let number = index - 1;
  let suffix = '';
  while (number > 0) {
    number -= 1;
    suffix = String.fromCharCode(97 + (number % 26)) + suffix;
    number = Math.floor(number / 26);
  }
  return `${label}-dupl-${suffix}`;
}

/**
 * @deprecated Rivipari (pair) functionality is deprecated.
 * Side a/b split rows are no longer created through the UI.
 * This code is preserved for backward compatibility with existing maps
 * that may contain split rows. Use Rivi with entry/headstone toggle instead.
 *
 * Splits a single row into two rows `a` and `b` that share a midline. The
 * original element is removed; undo puts it back at the same place.
 *
 * @param {any} doc
 * @param {string} id the single row's element id
 */
export function splitRowCommand(doc, id) {
  const original = resolve(doc, id);
  if (!original || original.getAttribute('data-kind') !== 'line') {
    throw new Error('select a line row to split');
  }
  if (original.getAttribute('data-side') !== 'single') {
    throw new Error('only a single row can be split');
  }
  const section = original.getAttribute('data-section');
  const line = original.getAttribute('data-line');
  const parts = splitPolygon(getPoints(original));
  const children = [
    { side: 'a', points: parts.a },
    { side: 'b', points: parts.b },
  ].map(({ side, points }) => {
    const { start, end } = rowEndEdges(points);
    return {
      id: newElementId(doc, `l-${section}-${line}-${side}`),
      side,
      points,
      start,
      end,
    };
  });
  let inserted = [];
  let parent = null;
  let index = -1;
  return {
    label: 'Jaa kahdeksi riviksi',
    do(target) {
      const node = resolve(target, id);
      parent = node.parentNode;
      index = [...parent.childNodes].indexOf(node);
      parent.removeChild(node);
      inserted = children.map((c) => {
        const el = target.createElementNS(SVG_NAMESPACE, 'polygon');
        el.setAttribute('id', c.id);
        el.setAttribute('data-kind', 'line');
        el.setAttribute('data-section', section);
        el.setAttribute('data-line', line);
        el.setAttribute('data-side', c.side);
        el.setAttribute('data-start', String(c.start));
        el.setAttribute('data-ends', 'shape');
        el.setAttribute('data-end', String(c.end));
        el.setAttribute('data-midline', formatPoints(parts.midline));
        el.setAttribute('points', formatPoints(c.points));
        parent.appendChild(el);
        return el;
      });
    },
    undo() {
      for (const el of inserted) if (el.parentNode) el.parentNode.removeChild(el);
      inserted = [];
      if (parent) parent.insertBefore(original, parent.childNodes[index] ?? null);
    },
  };
}

function mergeSplitPolygon(a, b) {
  const polygons = [getPoints(a), getPoints(b)];
  const counts = new Map();
  for (const points of polygons) {
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const q = points[(i + 1) % points.length];
      const key = [p, q]
        .map((point) => `${point.x.toFixed(3)},${point.y.toFixed(3)}`)
        .sort()
        .join('|');
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  const adjacency = new Map();
  const addEdge = (p, q) => {
    const pk = `${p.x.toFixed(3)},${p.y.toFixed(3)}`;
    const qk = `${q.x.toFixed(3)},${q.y.toFixed(3)}`;
    if (!adjacency.has(pk)) adjacency.set(pk, []);
    if (!adjacency.get(pk).includes(qk)) adjacency.get(pk).push(qk);
  };
  for (const points of polygons) {
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const q = points[(i + 1) % points.length];
      const key = [p, q]
        .map((point) => `${point.x.toFixed(3)},${point.y.toFixed(3)}`)
        .sort()
        .join('|');
      if (counts.get(key) !== 1) continue;
      addEdge(p, q);
      addEdge(q, p);
    }
  }

  const first = adjacency.keys().next().value;
  if (!first) return [];
  const firstPoint = polygons
    .flat()
    .find((point) => `${point.x.toFixed(3)},${point.y.toFixed(3)}` === first);
  const result = [firstPoint];
  let previous = null;
  let current = first;
  while (true) {
    const neighbors = adjacency.get(current) ?? [];
    const next = neighbors.find((key) => key !== previous);
    if (!next) break;
    const point = polygons
      .flat()
      .find((candidate) => `${candidate.x.toFixed(3)},${candidate.y.toFixed(3)}` === next);
    if (!point) break;
    if (next === first) break;
    result.push(point);
    previous = current;
    current = next;
  }
  return result;
}

/** Migrates every legacy a/b row pair to a single row. */
export function migrateLegacySplitRowsCommand(doc) {
  const pairs = new Map();
  const legacyNodes = [];
  for (const node of walkElements(doc.documentElement)) {
    if (node.getAttribute('data-kind') !== 'line') continue;
    const section = node.getAttribute('data-section');
    const line = node.getAttribute('data-line');
    const side = node.getAttribute('data-side');
    if (!section || !line || (side !== 'a' && side !== 'b')) continue;
    legacyNodes.push({ node, section, line, side });
    const key = `${section}\u0000${line}`;
    if (!pairs.has(key)) pairs.set(key, {});
    pairs.get(key)[side] = node;
  }

  const migrations = [];
  const migratedPairNodes = new Set();
  for (const [key, pair] of pairs) {
    if (!pair.a || !pair.b) continue;
    const [section, line] = key.split('\u0000');
    const points = mergeSplitPolygon(pair.a, pair.b);
    if (points.length < 3) continue;
    const { start, end } = chooseRowEnds(points);
    const longest = longestEdgePair(points);
    const counts = [pair.a, pair.b]
      .map((node) => Number(node.getAttribute('data-grave-count')))
      .filter((count) => Number.isInteger(count) && count >= 1);
    const graveCount = counts.length ? Math.max(...counts) : null;
    const widths =
      pair.a.getAttribute('data-grave-widths') ?? pair.b.getAttribute('data-grave-widths');
    migrations.push({
      pair,
      section,
      line,
      points,
      start,
      end,
      entry: longest.start,
      headstone: longest.end,
      graveCount,
      widths,
    });
    migratedPairNodes.add(pair.a);
    migratedPairNodes.add(pair.b);
  }
  for (const legacy of legacyNodes) {
    if (migratedPairNodes.has(legacy.node)) continue;
    migrations.push({ lone: legacy });
  }

  return {
    label: 'Siirrä legacy rivit uuteen muotoon',
    migratedCount: migrations.length,
    do(target) {
      for (const migration of migrations) {
        if (migration.lone) {
          const { node, section, line } = migration.lone;
          migration.oldId = node.getAttribute('id');
          migration.oldSide = node.getAttribute('data-side');
          migration.oldMidline = node.getAttribute('data-midline');
          migration.newId = uniqueId(target, `l-${section}-${line}-single`);
          node.setAttribute('id', migration.newId);
          node.setAttribute('data-side', 'single');
          node.removeAttribute('data-midline');
          continue;
        }
        const parent = migration.pair.a.parentNode;
        if (!parent) continue;
        const next = migration.pair.b.nextSibling;
        parent.removeChild(migration.pair.a);
        parent.removeChild(migration.pair.b);
        const id = uniqueId(target, `l-${migration.section}-${migration.line}-single`);
        const el = target.createElementNS(SVG_NAMESPACE, 'polygon');
        el.setAttribute('id', id);
        el.setAttribute('data-kind', 'line');
        el.setAttribute('data-section', migration.section);
        el.setAttribute('data-line', migration.line);
        el.setAttribute('data-side', 'single');
        el.setAttribute('data-start', String(migration.start));
        el.setAttribute('data-end', String(migration.end));
        el.setAttribute('data-ends', 'shape');
        el.setAttribute('data-entry-edge', String(migration.entry));
        el.setAttribute('data-headstone-edge', String(migration.headstone));
        if (migration.graveCount) {
          el.setAttribute('data-grave-count', String(migration.graveCount));
        }
        if (migration.widths) {
          el.setAttribute('data-grave-widths', migration.widths);
        }
        el.setAttribute('points', formatPoints(migration.points));
        migration.parent = parent;
        migration.next = next;
        migration.element = el;
        insertBeforeOrAppend(parent, el, next);
      }
    },
    undo(_target) {
      for (const migration of [...migrations].reverse()) {
        if (migration.lone) {
          migration.lone.node.setAttribute('id', migration.oldId);
          migration.lone.node.setAttribute('data-side', migration.oldSide);
          if (migration.oldMidline !== null) {
            migration.lone.node.setAttribute('data-midline', migration.oldMidline);
          }
          continue;
        }
        if (!migration.parent) continue;
        if (migration.element?.parentNode) migration.parent.removeChild(migration.element);
        if (migration.pair.a.parentNode !== migration.parent) {
          insertBeforeOrAppend(migration.parent, migration.pair.a, migration.next);
        }
        if (migration.pair.b.parentNode !== migration.parent) {
          insertBeforeOrAppend(migration.parent, migration.pair.b, migration.next);
        }
      }
    },
  };
}

/**
 * The grave widths for the row's graves, in reverse order, so each line stays on
 * its grave. Rows with no stored widths are left as they are.
 */
function reversedWidths(node) {
  const raw = node.getAttribute('data-grave-widths');
  if (raw === null) return {};
  const count = Number(node.getAttribute('data-grave-count')) || 0;
  const widths = loadGraveWidthsFromRow(node, count);
  const used = count > 0 ? widths.slice(0, count) : widths;
  return { 'data-grave-widths': used.reverse().join(',') };
}

/**
 * The attributes for a row whose numbered ends become `next`. The stored widths
 * are turned round when the numbering now runs the other way across the row, so
 * each divider stays where it is. `current` is what the row uses now.
 */
function rowEndAttributes(node, points, next) {
  const current = storedRowEnds(node, points);
  const turned = runsForward(points, next) !== runsForward(points, current);
  return {
    'data-start': String(next.start),
    'data-end': String(next.end),
    'data-ends': 'manual',
    ...(turned ? reversedWidths(node) : {}),
  };
}

/** The side an edge belongs to: four-sided rows group edges by side, others use the edge itself. */
function sideOf(points, edge) {
  const sides = fourSides(points);
  return sides ? sides.side[edge] : edge;
}

/** The longest edge of side `side`, or -1 when no edge belongs to it. */
function longestEdgeOfSide(points, side) {
  const sides = fourSides(points);
  let best = -1;
  let bestLength = -1;
  for (let j = 0; j < points.length; j++) {
    if (sides && sides.side[j] !== side) continue;
    if (!sides && j !== side) continue;
    const a = points[j];
    const b = points[(j + 1) % points.length];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length > bestLength) {
      best = j;
      bestLength = length;
    }
  }
  return best;
}

/**
 * Swaps the start and end edges of a row (the arrow reverses).
 * @param {any} doc
 * @param {string} id
 */
export function flipRowCommand(doc, id) {
  const node = resolve(doc, id);
  if (!node) throw new Error('row not found');
  const points = getPoints(node);
  // Swap the ends the row really uses (stored or from the shape), not the raw attributes.
  const current = storedRowEnds(node, points);
  const next = { start: current.end, end: current.start };
  return setAttributesCommand(doc, id, rowEndAttributes(node, points, next), 'Vaihda suunta');
}

/**
 * Cycles the start and end edge indices by +1 mod vertex count, letting the user
 * choose which pair of opposite sides are the numbered ends (1..N).
 *
 * @param {any} doc
 * @param {string} id
 */
export function rotateRowEdgesCommand(doc, id) {
  const node = resolve(doc, id);
  if (!node) throw new Error('row not found');
  const pts = getPoints(node);
  if (pts.length < 3) throw new Error('row needs at least 3 points');
  // Step by side: the start moves to the longest edge of the next side, and the
  // end is the edge opposite it. Four-point rows give the same as stepping by one.
  const current = storedRowEnds(node, pts);
  const sides = fourSides(pts);
  const nextSide = sides ? (sides.side[current.start] + 1) % sides.corners.length : null;
  const start =
    nextSide === null ? (current.start + 1) % pts.length : longestEdgeOfSide(pts, nextSide);
  const end = oppositeEdge(pts, start);
  return setAttributesCommand(doc, id, rowEndAttributes(node, pts, { start, end }), 'Kierrä sivut');
}

/**
 * Sets which edge is the entry point (green visualization).
 * @param {any} doc
 * @param {string} id
 * @param {number} edgeIndex - Edge number to set as entry
 */
export function setEntryEdgeCommand(doc, id, edgeIndex) {
  const node = resolve(doc, id);
  if (!node) throw new Error('row not found');
  const pts = getPoints(node);
  if (!Number.isInteger(edgeIndex) || edgeIndex < 0 || edgeIndex >= pts.length) {
    throw new Error(`edge index must be 0..${pts.length - 1}`);
  }
  return setAttributesCommand(doc, id, { 'data-entry-edge': String(edgeIndex) }, 'Aseta pääsy');
}

/**
 * Sets which edge is the headstone side (black visualization).
 * @param {any} doc
 * @param {string} id
 * @param {number} edgeIndex - Edge number to set as headstone
 */
export function setHeadstoneEdgeCommand(doc, id, edgeIndex) {
  const node = resolve(doc, id);
  if (!node) throw new Error('row not found');
  const pts = getPoints(node);
  if (!Number.isInteger(edgeIndex) || edgeIndex < 0 || edgeIndex >= pts.length) {
    throw new Error(`edge index must be 0..${pts.length - 1}`);
  }
  return setAttributesCommand(
    doc,
    id,
    { 'data-headstone-edge': String(edgeIndex) },
    'Aseta hautakivet',
  );
}

/**
 * Sets the grave-numbering start side. The opposite edge becomes the end side.
 * @param {any} doc
 * @param {string} id
 * @param {number} edgeIndex
 */
export function setGraveStartEdgeCommand(doc, id, edgeIndex) {
  const node = resolve(doc, id);
  if (!node) throw new Error('row not found');
  const pts = getPoints(node);
  if (!Number.isInteger(edgeIndex) || edgeIndex < 0 || edgeIndex >= pts.length) {
    throw new Error(`edge index must be 0..${pts.length - 1}`);
  }
  const current = storedRowEnds(node, pts);
  // The clicked edge becomes the start. Its end is the row's current start when the
  // click was on the old end (the numbering turns round), the row's current end when
  // it was on the old start, and otherwise the edge opposite the click.
  const side = sideOf(pts, edgeIndex);
  let end;
  if (side === sideOf(pts, current.end) && isUsableRowEnds(pts, edgeIndex, current.start)) {
    end = current.start;
  } else if (side === sideOf(pts, current.start) && isUsableRowEnds(pts, edgeIndex, current.end)) {
    end = current.end;
  } else {
    end = oppositeEdge(pts, edgeIndex);
  }
  return setAttributesCommand(
    doc,
    id,
    rowEndAttributes(node, pts, { start: edgeIndex, end }),
    'Aloita hautanumerointi t\u00e4lt\u00e4 sivulta',
  );
}

/**
 * Validation: check if entry and headstone edges are different.
 * Returns error message if same, null if valid.
 * @param {any} node
 * @returns {string | null}
 */
export function validateEdgeSelection(node) {
  if (!node) return null;
  const entryEdge = node.getAttribute('data-entry-edge');
  const headstoneEdge = node.getAttribute('data-headstone-edge');
  if (entryEdge === headstoneEdge) {
    return '⚠️ Pääsy ja hautakivet ovat samalla sivulla! Valitse eri sivut.';
  }
  return null;
}

/**
 * @deprecated Rivipari (pair) functionality is deprecated.
 * Side a/b split rows are no longer created through the UI.
 * This code is preserved for backward compatibility with existing maps
 * that may contain split rows. Use Rivi with entry/headstone toggle instead.

/**
 * Preview of grave places along a row's centre line: `[{ place, x, y }]` for the
 * row's places, from its first place to its last (see `placeRange`). Uses the
 * same `estimatePlace` rule as the server.
 *
 * @param {any} node a line element
 * @returns {{ place: number, x: number, y: number }[]}
 */
export function rowTicks(node) {
  const range = placeRange(node);
  if (!range) return [];
  const points = getPoints(node);
  const ends = storedRowEnds(node, points);
  const row = {
    points,
    start: ends.start,
    end: ends.end,
    count: range.to - range.from + 1,
    placeFrom: range.from,
    placeTo: range.to,
  };
  if (!centreLine(row.points, row.start, row.end)) return [];
  const ticks = [];
  for (let place = range.from; place <= range.to; place++) {
    const found = estimatePlace(row, place);
    if (found.point) ticks.push({ place, x: found.point.x, y: found.point.y });
  }
  return ticks;
}

/**
 * A grave point: a circle in the graves layer, identified by section, line,
 * place and optional slot (`g-<section>-<line>-<place>[-<slot>]`).
 *
 * @param {any} doc
 * @param {{ section: string, line: number, place: number, slot?: 'a' | 'b' | null, x: number, y: number }} grave
 */
export function createGravePointCommand(doc, { section, line, place, slot = null, x, y }) {
  if (!section || !Number.isInteger(line) || !Number.isInteger(place) || place < 1) {
    throw new Error('a grave point needs a section, a line and a place');
  }
  if (slot !== null && slot !== 'a' && slot !== 'b') throw new Error('slot must be a or b');
  const base = `g-${section}-${line}-${place}${slot ? `-${slot}` : ''}`;
  const attrs = {
    id: base,
    'data-kind': 'grave',
    'data-section': section,
    'data-line': String(line),
    'data-grave': String(place),
    cx: String(x),
    cy: String(y),
    r: String(GRAVE_RADIUS),
  };
  if (slot) attrs['data-slot'] = slot;
  attrs.id = newElementId(doc, base);
  return insertCommand(doc, { layer: 'graves', tag: 'circle', label: 'Lisää hauta', attrs });
}

/** Moves a grave point to a new centre. */
export function moveGravePointCommand(doc, id, { x, y }) {
  return setAttributesCommand(doc, id, { cx: String(x), cy: String(y) }, 'Siirrä hautaa');
}

const POINT_KINDS = new Set(['statue', 'tree']);
const PATH_KINDS = new Set(['path']);

/**
 * A feature element: a circle for statues and trees, a polygon for buildings
 * and areas, a polyline for paths. The element carries `data-feature` (the
 * database id) and `data-name`.
 *
 * @param {any} doc
 * @param {{ kind: string, featureId: string, name: string, points?: {x:number,y:number}[], point?: {x:number,y:number} }} feature
 */
export function createFeatureElementCommand(doc, { kind, featureId, name, points, point }) {
  const layer = KIND_LAYER[kind];
  if (!layer || layer === 'sections' || layer === 'lines' || layer === 'graves') {
    throw new Error(`not a feature kind: ${kind}`);
  }
  const base = `f-${kind}`;
  const attrs = {
    id: newElementId(doc, base),
    'data-kind': kind,
    'data-feature': featureId,
    'data-name': name,
  };
  let tag;
  if (POINT_KINDS.has(kind)) {
    if (!point) throw new Error(`a ${kind} is a point`);
    tag = 'circle';
    attrs.cx = String(point.x);
    attrs.cy = String(point.y);
    attrs.r = String(FEATURE_POINT_RADIUS);
  } else {
    if (!points || points.length < (PATH_KINDS.has(kind) ? 2 : 3)) {
      throw new Error(`a ${kind} needs more points`);
    }
    tag = PATH_KINDS.has(kind) ? 'polyline' : 'polygon';
    attrs.points = formatPoints(points);
  }
  return insertCommand(doc, { layer, tag, attrs, label: 'Lisää kohde' });
}

/** Changes a feature element's displayed name. */
export function setFeatureNameCommand(doc, id, name) {
  return setAttributesCommand(doc, id, { 'data-name': name }, 'Nimeä kohde');
}

function polygonCentroid(points) {
  let x = 0;
  let y = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
  }
  return { x: x / points.length, y: y / points.length };
}

/**
 * Assigns all line rows and grave points inside `sectionPoints` to `sectionLabel`,
 * preserving split `a`/`b` pairing and avoiding `(section, line)` / `id` collisions.
 * Returns null if nothing inside needs reassignment.
 *
 * @param {any} doc
 * @param {string} sectionLabel
 * @param {{ x: number, y: number }[]} sectionPoints
 */
export function assignSectionContentsCommand(doc, sectionLabel, sectionPoints) {
  if (!sectionPoints || sectionPoints.length < 3) return null;
  const usedLines = new Set();
  const rowGroups = new Map();
  const graves = [];

  for (const node of walkElements(doc.documentElement)) {
    const kind = node.getAttribute('data-kind');
    if (kind === 'line' && node.nodeName === 'polygon') {
      const sec = node.getAttribute('data-section') ?? '';
      const line = node.getAttribute('data-line') ?? '';
      if (sec === sectionLabel && line) usedLines.add(line);
      const key = `${sec}\0${line}`;
      if (!rowGroups.has(key)) rowGroups.set(key, []);
      rowGroups.get(key).push(node);
    } else if (kind === 'grave' && node.nodeName === 'circle') {
      graves.push(node);
    }
  }

  let nextLineNum = 1;
  const allocLine = () => {
    while (usedLines.has(String(nextLineNum))) nextLineNum++;
    const s = String(nextLineNum);
    usedLines.add(s);
    nextLineNum++;
    return s;
  };

  const changes = [];
  const lineRemap = new Map();
  let rowCount = 0;
  let graveCount = 0;

  for (const [key, nodes] of rowGroups.entries()) {
    const oldSec = nodes[0].getAttribute('data-section') ?? '';
    const oldLine = nodes[0].getAttribute('data-line') ?? '';
    if (oldSec === sectionLabel) continue;

    const inside = nodes.some((n) => {
      const pts = getPoints(n);
      return pts.length >= 3 && pointInPolygon(polygonCentroid(pts), sectionPoints);
    });
    if (!inside) continue;

    const keepOldLine = /^\d+$/.test(oldLine) && !usedLines.has(oldLine);
    const newLine = keepOldLine ? oldLine : allocLine();
    if (keepOldLine) usedLines.add(newLine);
    lineRemap.set(key, newLine);

    for (const n of nodes) {
      const id = n.getAttribute('id');
      changes.push({
        node: n,
        before: {
          id,
          'data-section': oldSec,
          'data-line': oldLine,
        },
        after: {
          id,
          'data-section': sectionLabel,
          'data-line': newLine,
        },
      });
      rowCount++;
    }
  }

  for (const g of graves) {
    const oldSec = g.getAttribute('data-section') ?? '';
    const oldLine = g.getAttribute('data-line') ?? '';
    if (oldSec === sectionLabel) continue;

    const cx = Number(g.getAttribute('cx'));
    const cy = Number(g.getAttribute('cy'));
    const remappedLine = lineRemap.get(`${oldSec}\0${oldLine}`);
    const inside =
      Number.isFinite(cx) && Number.isFinite(cy) && pointInPolygon({ x: cx, y: cy }, sectionPoints);
    if (!remappedLine && !inside) continue;

    const newLine = remappedLine ?? oldLine;
    const id = g.getAttribute('id');
    changes.push({
      node: g,
      before: {
        id,
        'data-section': oldSec,
        'data-line': oldLine,
      },
      after: {
        id,
        'data-section': sectionLabel,
        'data-line': newLine,
      },
    });
    graveCount++;
  }

  if (changes.length === 0) return null;

  return {
    label: 'Kohdista osaston rivit ja haudat',
    count: { rows: rowCount, graves: graveCount },
    do() {
      for (const c of changes) {
        for (const [k, v] of Object.entries(c.after)) {
          if (v === null || v === undefined) c.node.removeAttribute(k);
          else c.node.setAttribute(k, v);
        }
      }
    },
    undo() {
      for (let i = changes.length - 1; i >= 0; i--) {
        const c = changes[i];
        for (const [k, v] of Object.entries(c.before)) {
          if (v === null || v === undefined) c.node.removeAttribute(k);
          else c.node.setAttribute(k, v);
        }
      }
    },
  };
}

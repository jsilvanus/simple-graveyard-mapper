import {
  ALLOWED_ATTRIBUTES,
  ALLOWED_ELEMENTS,
  DATA_ATTRIBUTES,
  DRAWN_ELEMENTS,
  KIND_LAYER,
  LAYER_KINDS,
  LINE_SIDES,
  MAP_AREA_KINDS,
  SCHEMA_VERSION,
  SLOTS,
  TEXT_ELEMENTS,
} from './schema.js';
import { numberTokens } from './numbers.js';
import { parsePathCommands } from './geometry.js';
import { attr, childElements, isBlank, walkElements } from './xml.js';

const ALLOWED_ELEMENT_SET = new Set(ALLOWED_ELEMENTS);
const ALLOWED_ATTR_SET = new Set([...ALLOWED_ATTRIBUTES, ...DATA_ATTRIBUTES]);
const DRAWN_SET = new Set(DRAWN_ELEMENTS);
const TEXT_SET = new Set(TEXT_ELEMENTS);
const POSITIVE_INT = /^[1-9]\d*$/;
const INDEX = /^(?:0|[1-9]\d*)$/;

/**
 * Checks a parsed document against the rules of section 3.
 *
 * Every rule violation is an error. The caller decides what they mean: a save
 * reports them as warnings, a publish refuses when there is any error.
 * Warnings are soft notes that never block anything.
 *
 * Rules: 1 allowed content and schema version, 2 layers and drawn elements,
 * 3 unique ids, 4 line pairs, 5 line geometry and counts, 6 grave points,
 * and (in the caller) 7 save versus publish.
 *
 * @param {any} doc
 * @returns {{ errors: Issue[], warnings: Issue[] }}
 */
export function validate(doc) {
  const errors = [];
  const warnings = [];
  const err = (rule, message, id) => errors.push(issue(rule, message, id));
  const warn = (rule, message, id) => warnings.push(issue(rule, message, id));

  const root = doc.documentElement;
  if (!root || root.nodeName !== 'svg') {
    err(1, 'root element must be <svg>');
    return { errors, warnings };
  }
  if (attr(root, 'data-sigma-schema') !== SCHEMA_VERSION) {
    err(1, 'data-sigma-schema="1" is missing');
  }

  // Rule 1: only allowed elements, attributes and text.
  const everything = [root, ...walkElements(root)];
  for (const el of everything) {
    const id = attr(el, 'id') ?? undefined;
    if (!ALLOWED_ELEMENT_SET.has(el.nodeName)) {
      err(1, `element <${el.nodeName}> is not allowed`, id);
    }
    for (let i = 0; i < el.attributes.length; i++) {
      const name = el.attributes.item(i).name;
      if (!ALLOWED_ATTR_SET.has(name)) {
        err(1, `attribute ${name} on <${el.nodeName}> is not allowed`, id);
      }
    }
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 3 || child.nodeType === 4) {
        if (!isBlank(child.data) && !TEXT_SET.has(el.nodeName)) {
          err(1, `text is not allowed in <${el.nodeName}>`, id);
        }
      } else if (child.nodeType !== 1) {
        err(1, `comments and processing instructions are not allowed in <${el.nodeName}>`, id);
      }
    }
  }

  // Rule 2: layer groups and drawn elements.
  const layerNames = new Set();
  for (const child of childElements(root)) {
    const layer = attr(child, 'data-layer');
    if (layer === null) continue;
    const id = attr(child, 'id') ?? undefined;
    if (!LAYER_KINDS.includes(layer)) {
      err(2, `unknown layer "${layer}"`, id);
    } else if (layerNames.has(layer)) {
      err(2, `layer "${layer}" appears more than once`, id);
    }
    layerNames.add(layer);
  }
  for (const el of walkElements(root)) {
    if (attr(el, 'data-layer') !== null && el.parentNode !== root) {
      err(2, 'layer groups must be direct children of <svg>', attr(el, 'id') ?? undefined);
    }
  }
  for (const el of walkElements(root)) {
    if (!DRAWN_SET.has(el.nodeName)) continue;
    const id = attr(el, 'id') ?? undefined;
    const layerEl = nearestLayer(el);
    if (!layerEl) {
      err(2, `<${el.nodeName}> is outside any layer group`, id);
      continue;
    }
    const kind = attr(el, 'data-kind');
    if (kind === null) {
      err(2, `<${el.nodeName}> has no data-kind`, id);
      continue;
    }
    const expected = KIND_LAYER[kind];
    if (!expected) {
      err(2, `unknown data-kind "${kind}"`, id);
      continue;
    }
    const layer = attr(layerEl, 'data-layer');
    if (layer !== expected) {
      err(2, `data-kind "${kind}" belongs in layer "${expected}", found in "${layer}"`, id);
    }
  }

  // Rule 3: unique ids.
  const ids = new Set();
  for (const el of everything) {
    const id = attr(el, 'id');
    if (id === null) continue;
    if (ids.has(id)) err(3, `duplicate id "${id}"`, id);
    ids.add(id);
  }

  // Rule 4: row side values remain readable for backward compatibility.
  // Legacy a/b split rows are normalized by the editor migration command.
  const lineEls = everything.filter(
    (el) => attr(el, 'data-kind') === 'line' || attr(el, 'data-kind') === 'row',
  );
  const groups = new Map();
  const validLineKeys = new Set();
  for (const el of lineEls) {
    const id = attr(el, 'id') ?? undefined;
    const section = attr(el, 'data-section');
    const line = attr(el, 'data-line');
    const side = attr(el, 'data-side');
    let ok = true;
    if (!section) {
      err(4, 'line has no data-section', id);
      ok = false;
    }
    if (line === null || !POSITIVE_INT.test(line)) {
      err(4, 'line has no valid data-line (integer ≥ 1)', id);
      ok = false;
    }
    if (!LINE_SIDES.includes(side)) {
      err(4, 'data-side must be single', id);
      ok = false;
    }
    if (!ok) continue;
    const key = `${section}\u0000${line}`;
    validLineKeys.add(key);
    if (!groups.has(key)) groups.set(key, { sides: [], id, section, line });
    groups.get(key).sides.push(side);
  }
  const displayLabels = new Map();
  for (const group of groups.values()) {
    const groupNode = lineEls.find(
      (el) => attr(el, 'data-section') === group.section && attr(el, 'data-line') === group.line,
    );
    const label = attr(groupNode, 'data-line-label') ?? group.line;
    const key = `${group.section}\u0000${label}`;
    if (!displayLabels.has(key)) displayLabels.set(key, []);
    displayLabels.get(key).push(group.id);
    if (label.includes('-dupl')) {
      warn(
        'duplicate-line-number',
        `duplicate row number "${label}" was created while splitting ${group.section}.${label.split('-dupl')[0]}`,
        group.id,
      );
    }
  }
  for (const [key, ids] of displayLabels) {
    if (ids.length < 2) continue;
    const [section, label] = key.split('\u0000');
    warnings.push({
      rule: 'duplicate-line-number',
      id: ids[1],
      ids,
      message: `duplicate row number "${label}" in section ${section}`,
    });
  }

  // Rule 5: line geometry, edge indices and grave counts.
  for (const el of lineEls) {
    const id = attr(el, 'id') ?? undefined;
    const numbers = numberTokens(attr(el, 'points')).length;
    const n = Math.floor(numbers / 2);
    if (numbers % 2 !== 0 || n < 3) {
      err(5, 'line polygon needs at least 3 points', id);
    }
    const start = indexAttr(el, 'data-start');
    const end = indexAttr(el, 'data-end');
    if (start === null || start >= n) {
      err(5, 'data-start must be an edge index from 0 to the point count minus 1', id);
    }
    if (end === null || end >= n) {
      err(5, 'data-end must be an edge index from 0 to the point count minus 1', id);
    }
    if (start !== null && end !== null && start === end) {
      err(5, 'data-start and data-end must differ', id);
    }
    const count = attr(el, 'data-grave-count');
    if (count !== null && !POSITIVE_INT.test(count)) {
      err(5, 'data-grave-count must be an integer ≥ 1', id);
    }
    if (count === null) {
      warn('no-grave-count', 'no data-grave-count: this line has no estimated points', id);
    }
  }

  // Rule 6: grave points name an existing line and carry valid grave and slot.
  for (const el of everything) {
    if (attr(el, 'data-kind') !== 'grave') continue;
    const id = attr(el, 'id') ?? undefined;
    const section = attr(el, 'data-section');
    const line = attr(el, 'data-line');
    if (!section || line === null || !validLineKeys.has(`${section}\u0000${line}`)) {
      err(6, 'grave point names no existing (section, line)', id);
    }
    const grave = attr(el, 'data-grave');
    if (grave === null || !POSITIVE_INT.test(grave)) {
      err(6, 'data-grave must be an integer ≥ 1', id);
    }
    const slot = attr(el, 'data-slot');
    if (slot !== null && !SLOTS.includes(slot)) {
      err(6, 'data-slot must be a or b', id);
    }
  }

  // Depths of one place share one map point, so two grave points for the same
  // (section, line, place) are a mistake: only the first one is used.
  const pointPlaces = new Map();
  for (const el of everything) {
    if (attr(el, 'data-kind') !== 'grave') continue;
    const key = `${attr(el, 'data-section')}\u0000${attr(el, 'data-line')}\u0000${attr(el, 'data-grave')}`;
    const id = attr(el, 'id') ?? undefined;
    if (pointPlaces.has(key)) {
      warn('duplicate-grave-point', 'two grave points for one place: only the first is used', id);
    } else {
      pointPlaces.set(key, id);
    }
  }

  // Curved shapes and independently curved road edges use explicit, finite
  // cubic control points so the geometry remains lossless after serialization.
  for (const el of everything) {
    const id = attr(el, 'id') ?? undefined;
    const areaKind = attr(el, 'data-area-kind');
    if (areaKind !== null && !MAP_AREA_KINDS.includes(areaKind)) {
      err(7, `unknown data-area-kind "${areaKind}"`, id);
    }
    if (areaKind !== null && attr(el, 'data-kind') !== 'area') {
      err(7, 'data-area-kind is only valid on map areas', id);
    }
    const rawPoints = attr(el, 'data-shape-points');
    const rawEdges = attr(el, 'data-curve-edges');
    if (rawPoints !== null) {
      const points = jsonArray(rawPoints);
      if (points === null || points.length < 3 || points.some((point) => !finitePoint(point))) {
        err(7, 'data-shape-points must contain at least 3 finite points', id);
      } else if (rawEdges !== null) {
        const edges = jsonArray(rawEdges);
        if (
          edges === null ||
          edges.length !== points.length ||
          edges.some((curve) => curve !== null && !finiteCubic(curve))
        ) {
          err(7, 'data-curve-edges must contain one finite cubic per shape edge', id);
        }
      }
    } else if (rawEdges !== null) {
      err(7, 'data-curve-edges requires data-shape-points', id);
    }
    const roadCurves = attr(el, 'data-road-edge-curves');
    if (roadCurves !== null) {
      let value;
      try {
        value = JSON.parse(roadCurves);
      } catch {
        value = null;
      }
      const segmentCount = Math.max(0, pathPointCount(attr(el, 'd')) - 1);
      if (
        !['road', 'pathway'].includes(attr(el, 'data-kind')) ||
        !Array.isArray(value?.left) ||
        !Array.isArray(value?.right) ||
        value.left.length !== value.right.length ||
        value.left.length !== segmentCount ||
        [...value.left, ...value.right].some((curve) => curve !== null && !finiteCubic(curve))
      ) {
        err(7, 'data-road-edge-curves must contain left and right finite cubic arrays', id);
      }
    }
  }

  return { errors, warnings };
}

/**
 * @typedef {{ rule: number | string, id?: string, message: string }} Issue
 */

function issue(rule, message, id) {
  return id === undefined ? { rule, message } : { rule, id, message };
}

function indexAttr(el, name) {
  const value = attr(el, name);
  if (value === null || !INDEX.test(value)) return null;
  return Number(value);
}

function jsonArray(value) {
  try {
    const result = JSON.parse(value);
    return Array.isArray(result) ? result : null;
  } catch {
    return null;
  }
}

function finitePoint(point) {
  return point && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y));
}

function finiteCubic(curve) {
  return curve && finitePoint(curve.c1) && finitePoint(curve.c2);
}

function pathPointCount(data) {
  let count = 0;
  for (const { cmd, args } of parsePathCommands(data)) {
    const kind = cmd.toUpperCase();
    if (kind === 'C') count += Math.floor(args.length / 6);
    else if (kind === 'Q' || kind === 'S') count += Math.floor(args.length / 4);
    else if (kind === 'M' || kind === 'L' || kind === 'T') count += Math.floor(args.length / 2);
    else if (kind === 'H' || kind === 'V') count += args.length;
  }
  return count;
}

function nearestLayer(el) {
  let node = el.parentNode;
  while (node && node.nodeType === 1) {
    if (attr(node, 'data-layer') !== null) return node;
    node = node.parentNode;
  }
  return null;
}

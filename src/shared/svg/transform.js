import { formatNumber, numberTokens } from './numbers.js';
import { parsePathCommands } from './geometry.js';
import { attr, walkElements } from './xml.js';

const IDENTITY = [1, 0, 0, 1, 0, 0];
const FUNCTION = /(matrix|translate|scale|rotate)\s*\(([^)]*)\)/g;

/**
 * Parses an SVG transform list into one affine matrix [a, b, c, d, e, f].
 * Supports matrix, translate, scale and rotate. Returns null for anything else.
 * @param {string | null} text
 * @returns {number[] | null}
 */
export function parseTransform(text) {
  if (text === null) return IDENTITY.slice();
  let total = IDENTITY.slice();
  for (const match of text.matchAll(FUNCTION)) {
    const values = numberTokens(match[2]).map(Number);
    let m;
    if (match[1] === 'matrix' && values.length === 6) m = values;
    else if (match[1] === 'translate' && values.length >= 1 && values.length <= 2) {
      m = [1, 0, 0, 1, values[0], values[1] ?? 0];
    } else if (match[1] === 'scale' && values.length >= 1 && values.length <= 2) {
      m = [values[0], 0, 0, values[1] ?? values[0], 0, 0];
    } else if (match[1] === 'rotate' && values.length === 1) {
      const r = (values[0] * Math.PI) / 180;
      m = [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
    } else return null;
    total = multiply(total, m);
  }
  // Anything left over (separators aside) is a function we do not understand.
  if (text.replace(FUNCTION, '').replace(/[\s,]/g, '') !== '') return null;
  return total;
}

function multiply([a1, b1, c1, d1, e1, f1], [a2, b2, c2, d2, e2, f2]) {
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

const apply = ([a, b, c, d, e, f], x, y) => [a * x + c * y + e, b * x + d * y + f];
const isTranslation = ([a, b, c, d]) => a === 1 && b === 0 && c === 0 && d === 1;

const fmt = (x, y) => `${formatNumber(x)} ${formatNumber(y)}`;

/**
 * Rewrites path data so that every point goes through `m`. The output uses
 * absolute commands only. Returns null when an arc would need reshaping.
 * @param {string} d
 * @param {number[]} m
 * @returns {string | null}
 */
export function transformPathData(d, m) {
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCubic = null; // absolute second control point of a previous C/S
  let lastQuad = null; // absolute control point of a previous Q/T
  const out = [];
  for (const { cmd, args } of parsePathCommands(d)) {
    const rel = cmd === cmd.toLowerCase();
    const K = cmd.toUpperCase();
    const bx = rel ? cx : 0;
    const by = rel ? cy : 0;
    const pt = (i) => [args[i] + bx, args[i + 1] + by];
    if (K === 'M' || K === 'L' || K === 'T') {
      const [x, y] = pt(0);
      let ctrl = null;
      if (K === 'T') {
        ctrl = lastQuad ? [2 * cx - lastQuad[0], 2 * cy - lastQuad[1]] : [cx, cy];
        out.push(`Q ${fmt(...apply(m, ...ctrl))} ${fmt(...apply(m, x, y))}`);
      } else {
        out.push(`${K === 'M' ? 'M' : 'L'} ${fmt(...apply(m, x, y))}`);
      }
      if (K === 'M') [sx, sy] = [x, y];
      lastQuad = K === 'T' ? ctrl : null;
      lastCubic = null;
      [cx, cy] = [x, y];
    } else if (K === 'H' || K === 'V') {
      const x = K === 'H' ? args[0] + (rel ? cx : 0) : cx;
      const y = K === 'V' ? args[0] + (rel ? cy : 0) : cy;
      out.push(`L ${fmt(...apply(m, x, y))}`);
      [cx, cy] = [x, y];
      lastCubic = null;
      lastQuad = null;
    } else if (K === 'C' || K === 'S') {
      let c1;
      let rest;
      if (K === 'C') {
        c1 = pt(0);
        rest = 2;
      } else {
        c1 = lastCubic ? [2 * cx - lastCubic[0], 2 * cy - lastCubic[1]] : [cx, cy];
        rest = 0;
      }
      const c2 = pt(rest);
      const [x, y] = pt(rest + 2);
      out.push(`C ${fmt(...apply(m, ...c1))} ${fmt(...apply(m, ...c2))} ${fmt(...apply(m, x, y))}`);
      lastCubic = c2;
      lastQuad = null;
      [cx, cy] = [x, y];
    } else if (K === 'Q') {
      const c1 = pt(0);
      const [x, y] = pt(2);
      out.push(`Q ${fmt(...apply(m, ...c1))} ${fmt(...apply(m, x, y))}`);
      lastQuad = c1;
      lastCubic = null;
      [cx, cy] = [x, y];
    } else if (K === 'A') {
      if (!isTranslation(m)) return null;
      const [x, y] = pt(5);
      const t = apply(m, x, y);
      out.push(
        `A ${formatNumber(args[0])} ${formatNumber(args[1])} ${formatNumber(args[2])} ${args[3]} ${args[4]} ${fmt(...t)}`,
      );
      [cx, cy] = [x, y];
      lastCubic = null;
      lastQuad = null;
    } else if (K === 'Z') {
      out.push('Z');
      [cx, cy] = [sx, sy];
      lastCubic = null;
      lastQuad = null;
    } else {
      return null;
    }
  }
  return out.join(' ');
}

const POINT_JSON_ATTRS = ['data-shape-points', 'data-road-profile'];
const CURVE_JSON_ATTRS = ['data-curve-edges', 'data-road-edge-curves'];
const COORD_ATTRS = ['x', 'y', 'cx', 'cy', 'x1', 'y1', 'x2', 'y2', 'd', 'r', 'points'];

/**
 * Plans the edits that move a `<g transform>` into the shapes below it and
 * drop the transform. Nothing is changed here: the caller applies `edits`,
 * each `{ el, name, value }` with value null meaning "remove the attribute".
 *
 * Refuses (ok: false, with a reason) when a shape cannot be moved exactly,
 * for example a non-uniform scale on a circle or an arc under rotation.
 *
 * @param {any} group
 * @returns {{ ok: true, edits: { el: any, name: string, value: string | null }[] } | { ok: false, reason: string }}
 */
export function planGroupTransform(group) {
  const m = parseTransform(attr(group, 'transform'));
  if (!m) return { ok: false, reason: 'unsupported transform' };
  const fail = (reason) => ({ ok: false, reason });

  // Background items are drawn from data-dx / data-dy / data-scale, so their
  // transform is folded into those values and their children are left alone.
  // Their picture then stays exactly where and as large as it was.
  if (attr(group, 'data-layer') === 'background') {
    const edits = [];
    for (const child of childElementsOf(group)) {
      if (!isBackgroundItem(child)) return fail('background layer holds a non-background child');
      const planned = planBackgroundItem(child, m);
      if (!planned.ok) return planned;
      edits.push(...planned.edits);
    }
    edits.push({ el: group, name: 'transform', value: null });
    return { ok: true, edits };
  }
  if (isBackgroundItem(group)) {
    const planned = planBackgroundItem(group, m);
    if (!planned.ok) return planned;
    return { ok: true, edits: [...planned.edits, { el: group, name: 'transform', value: null }] };
  }

  const edits = [];
  for (const el of walkElements(group)) {
    if (el.nodeName === 'g' && attr(el, 'transform') !== null) return fail('nested transform');
    const set = (name, value) => edits.push({ el, name, value });
    const name = el.nodeName;
    if (name === 'polygon' || name === 'polyline') {
      const nums = numberTokens(attr(el, 'points')).map(Number);
      const pts = [];
      for (let i = 0; i + 1 < nums.length; i += 2) pts.push(apply(m, nums[i], nums[i + 1]));
      set('points', pts.map(([x, y]) => fmt(x, y).replace(' ', ',')).join(' '));
    } else if (name === 'path') {
      const d = attr(el, 'd');
      if (d !== null) {
        const next = transformPathData(d, m);
        if (next === null) return fail('arc under a non-translation transform');
        set('d', next);
      }
    } else if (name === 'circle') {
      if (!isTranslation(m) && !(m[0] === m[3] && m[1] === 0 && m[2] === 0)) {
        return fail('non-uniform transform on a circle');
      }
      const [cx, cy] = apply(m, Number(attr(el, 'cx') ?? 0), Number(attr(el, 'cy') ?? 0));
      set('cx', formatNumber(cx));
      set('cy', formatNumber(cy));
      if (!isTranslation(m)) set('r', formatNumber(Number(attr(el, 'r') ?? 0) * m[0]));
    } else {
      for (const coord of COORD_ATTRS) {
        if (attr(el, coord) !== null) return fail(`cannot move <${name} ${coord}>`);
      }
    }
    for (const json of POINT_JSON_ATTRS) {
      const value = attr(el, json);
      if (value === null) continue;
      const parsed = parseJson(value);
      if (parsed === null) return fail(`${json} is not valid JSON`);
      set(json, JSON.stringify(mapPoints(parsed, m)));
    }
    for (const curves of CURVE_JSON_ATTRS) {
      const value = attr(el, curves);
      if (value === null) continue;
      const parsed = parseJson(value);
      if (parsed === null) return fail(`${curves} is not valid JSON`);
      set(curves, JSON.stringify(mapCurves(parsed, m)));
    }
    const midline = attr(el, 'data-midline');
    if (midline !== null) {
      const nums = numberTokens(midline).map(Number);
      const pts = [];
      for (let i = 0; i + 1 < nums.length; i += 2) pts.push(apply(m, nums[i], nums[i + 1]));
      set('data-midline', pts.map(([x, y]) => fmt(x, y).replace(' ', ',')).join(' '));
    }
  }
  edits.push({ el: group, name: 'transform', value: null });
  return { ok: true, edits };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function mapPoints(value, m) {
  if (Array.isArray(value)) return value.map((p) => mapPoints(p, m));
  if (value && typeof value === 'object') {
    if ('x' in value && 'y' in value) {
      const [x, y] = apply(m, Number(value.x), Number(value.y));
      return { ...value, x, y };
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = mapPoints(v, m);
    return out;
  }
  return value;
}

function mapCurves(value, m) {
  if (Array.isArray(value)) return value.map((c) => mapCurves(c, m));
  if (value && typeof value === 'object') {
    if ('c1' in value && 'c2' in value) {
      const c1 = apply(m, Number(value.c1.x), Number(value.c1.y));
      const c2 = apply(m, Number(value.c2.x), Number(value.c2.y));
      return {
        ...value,
        c1: { ...value.c1, x: c1[0], y: c1[1] },
        c2: { ...value.c2, x: c2[0], y: c2[1] },
      };
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = mapCurves(v, m);
    return out;
  }
  return value;
}

function childElementsOf(el) {
  return [...el.childNodes].filter((node) => node.nodeType === 1);
}

/** A group that the editor draws as a background picture or tileset. */
export function isBackgroundItem(el) {
  if (el.nodeName !== 'g') return false;
  const id = attr(el, 'id') ?? '';
  return (
    ['data-asset', 'data-tileset', 'data-dx', 'data-dy', 'data-scale', 'data-role'].some(
      (name) => attr(el, name) !== null,
    ) ||
    id === 'bg' ||
    id.startsWith('bg-')
  );
}

/**
 * Folds a transform into a background item's own placement. The editor draws
 * the item as translate(dx dy) scale(scale), so the result is that placement
 * composed with the transform. Only uniform scale and translation can be
 * represented this way.
 */
function planBackgroundItem(el, m) {
  const scale = Number(attr(el, 'data-scale') ?? 1);
  const dx = Number(attr(el, 'data-dx') ?? 0);
  const dy = Number(attr(el, 'data-dy') ?? 0);
  const [a, b, c, d, e, f] = multiply(m, [scale, 0, 0, scale, dx, dy]);
  const eps = 1e-9;
  if (Math.abs(b) > eps || Math.abs(c) > eps || Math.abs(a - d) > eps) {
    return { ok: false, reason: 'background is rotated or skewed' };
  }
  return {
    ok: true,
    edits: [
      { el, name: 'data-scale', value: formatNumber(a) },
      { el, name: 'data-dx', value: formatNumber(e) },
      { el, name: 'data-dy', value: formatNumber(f) },
    ],
  };
}

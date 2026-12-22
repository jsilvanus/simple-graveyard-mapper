/**
 * The rows already on the map that an agent should not report again: their boxes in background
 * pixels, with the section and the printed label only. Names never go here: a label that does
 * not look like a row number (a short letter group, a number, at most four digits) is left out,
 * and a section label longer than 20 characters is left out. Pure: no page access.
 */

import { walkElements } from '../../../shared/svg/xml.js';
import { getPoints } from './editOps.js';

/** The most known rows a run may carry (the server refuses more). */
export const MAX_KNOWN_ROWS = 1000;
const LABEL_PATTERN = /^[\p{L}]{0,2}\s?\d{1,4}\s?[\p{L}]?$/u;
const SECTION_PATTERN = /^[\p{L}\d][\p{L}\d .-]{0,19}$/u;

/**
 * @param {string | null | undefined} value
 * @returns {string | null} the value when it is a plain label, otherwise null
 */
export function plainLabel(value) {
  const text = String(value ?? '').trim();
  return text && LABEL_PATTERN.test(text) ? text : null;
}

/** @returns {string | null} the section label when it is a plain short label */
function plainSection(value) {
  const text = String(value ?? '').trim();
  return text && SECTION_PATTERN.test(text) ? text : null;
}

/**
 * The rows of the map that meet a rectangle of the active background.
 *
 * @param {any} doc the SVG document
 * @param {{
 *   rect: { x: number, y: number, width: number, height: number },
 *   geo: { dx: number, dy: number, scale: number },
 * }} input rect in background pixels; geo places the background on the map
 * @returns {{ section: string | null, label: string | null, box: [number, number, number, number] }[]}
 */
export function knownRowsIn(doc, { rect, geo }) {
  const out = [];
  if (!doc) return out;
  const scale = geo.scale || 1;
  for (const node of walkElements(doc.documentElement)) {
    const kind = node.getAttribute('data-kind');
    if (kind !== 'line' && kind !== 'row') continue;
    const points = getPoints(node);
    if (points.length < 3) continue;
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const x0 = Math.max(0, Math.floor((Math.min(...xs) - geo.dx) / scale));
    const y0 = Math.max(0, Math.floor((Math.min(...ys) - geo.dy) / scale));
    const x1 = Math.max(0, Math.ceil((Math.max(...xs) - geo.dx) / scale));
    const y1 = Math.max(0, Math.ceil((Math.max(...ys) - geo.dy) / scale));
    if (x1 <= x0 || y1 <= y0) continue;
    const meets =
      x1 > rect.x && x0 < rect.x + rect.width && y1 > rect.y && y0 < rect.y + rect.height;
    if (!meets) continue;
    out.push({
      section: plainSection(node.getAttribute('data-section')),
      // The printed label when the row has one; a row without it (made before labels, or by a
      // suggestion whose label is the number) is known by its row number.
      label: plainLabel(node.getAttribute('data-line-label') || node.getAttribute('data-line')),
      box: [x0, y0, x1, y1],
    });
    if (out.length === MAX_KNOWN_ROWS) break;
  }
  return out;
}

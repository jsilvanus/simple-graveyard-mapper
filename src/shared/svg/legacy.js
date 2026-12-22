import { SvgError } from './errors.js';
import { pathBounds, parsePoints } from './geometry.js';
import { formatNumber } from './numbers.js';
import { parse, serialize } from './parse.js';
import { sanitize } from './sanitize.js';
import { DRAWN_ELEMENTS, SCHEMA_VERSION } from './schema.js';
import { validate } from './validate.js';
import { repairDocument } from './repair.js';
import { attr, escapeAttr, walkElements } from './xml.js';

/**
 * Converts a legacy section map to schema 1.
 *
 * Input: section shapes are `<path>` or `<polygon>` elements with
 * `data-osasto="<label>"`. The file's own `viewBox` may be wrong and is
 * ignored. Output: one `sections` layer with `data-kind="section"`,
 * `data-section=<label>` and stable ids `s-<label>` (suffixed `-2`, `-3`, … for
 * repeated labels). The `viewBox` is the real coordinate bounds of the section
 * shapes.
 *
 * Everything else is dropped. Disallowed content is stripped and reported, and
 * so are drawn elements that carry no `data-osasto`. Arc bounds are approximate
 * and say so. A DOCTYPE or entities make the input fail, as in `parse`.
 *
 * @param {string} svgText
 * @returns {{ svgText: string, report: {
 *   sections: number,
 *   viewBox: { before: string | null, after: string },
 *   removed: Array<{ kind: string, name: string, element?: string, reason: string }>,
 *   dropped: Array<{ kind: string, name: string, reason: string }>,
 *   warnings: string[],
 *   validation: { errors: unknown[], warnings: unknown[] },
 * } }}
 */
export function legacyImport(svgText) {
  const doc = parse(svgText);
  const root = doc.documentElement;
  if (root.nodeName !== 'svg') {
    throw new SvgError('legacy input root element must be <svg>', { code: 'root' });
  }
  const dropped = [];
  const warnings = [];
  const viewBoxBefore = attr(root, 'viewBox');

  // 1. Collect section shapes first, while data-osasto is still present.
  const labelled = [];
  const sections = [];
  for (const el of walkElements(root)) {
    const label = attr(el, 'data-osasto');
    if (label === null) continue;
    labelled.push(el);
    const trimmed = label.trim();
    let d = null;
    if (el.nodeName === 'path') d = attr(el, 'd');
    else if (el.nodeName === 'polygon') d = polygonToPath(parsePoints(attr(el, 'points')));
    if (trimmed === '') {
      dropped.push({ kind: 'section', name: el.nodeName, reason: 'empty data-osasto' });
    } else if (!d) {
      dropped.push({
        kind: 'section',
        name: trimmed,
        reason: 'no drawable geometry (path or polygon)',
      });
    } else {
      sections.push({ label: trimmed, d });
    }
  }

  // 2. Anything drawable that is not a labelled section is dropped.
  const labelledSet = new Set(labelled);
  for (const el of walkElements(root)) {
    if (DRAWN_ELEMENTS.includes(el.nodeName) && !labelledSet.has(el)) {
      dropped.push({ kind: 'element', name: el.nodeName, reason: 'no data-osasto; not imported' });
    }
  }

  // 3. Remove the legacy label so the sanitizer does not report it, then strip the rest.
  for (const el of labelled) el.removeAttribute('data-osasto');
  const { removed } = sanitize(doc, { mode: 'import' });
  if (removed.some((r) => r.kind === 'attribute' && r.name === 'transform')) {
    warnings.push('transform attributes were dropped; check the section geometry');
  }

  if (sections.length === 0) {
    throw new SvgError('no section shapes (data-osasto) found', { code: 'no_sections' });
  }

  // 4. Bounds from real coordinates.
  const bounded = [];
  let box = null;
  let approximate = false;
  for (const s of sections) {
    const b = pathBounds(s.d);
    if (!b) {
      dropped.push({ kind: 'section', name: s.label, reason: 'no coordinates' });
      continue;
    }
    approximate = approximate || b.approximate === true;
    box = box
      ? {
          minX: Math.min(box.minX, b.minX),
          minY: Math.min(box.minY, b.minY),
          maxX: Math.max(box.maxX, b.maxX),
          maxY: Math.max(box.maxY, b.maxY),
        }
      : { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY };
    bounded.push(s);
  }
  if (!box) {
    throw new SvgError('no section shape has coordinates', { code: 'no_sections' });
  }
  if (approximate) warnings.push('arc bounds are approximate (end points only)');

  let width = box.maxX - box.minX;
  let height = box.maxY - box.minY;
  if (width === 0 || height === 0) {
    warnings.push('section bounds have zero width or height; widened to 1');
  }
  width = width === 0 ? 1 : width;
  height = height === 0 ? 1 : height;
  const viewBox = [box.minX, box.minY, width, height].map(formatNumber).join(' ');

  // 5. Stable ids and duplicate-label check.
  const usedIds = new Set();
  const labelCounts = new Map();
  for (const s of bounded) labelCounts.set(s.label, (labelCounts.get(s.label) ?? 0) + 1);
  for (const [label, count] of labelCounts) {
    if (count > 1) warnings.push(`section label "${label}" appears ${count} times`);
  }
  const pieces = bounded.map((s) => {
    const base = `s-${s.label.replace(/[^A-Za-z0-9_-]+/g, '') || 'x'}`;
    let id = base;
    for (let n = 2; usedIds.has(id); n++) id = `${base}-${n}`;
    usedIds.add(id);
    return `    <path id="${escapeAttr(id)}" data-kind="section" data-section="${escapeAttr(s.label)}" d="${escapeAttr(s.d)}"/>`;
  });

  // 6. Build the schema 1 document, then check it with the same rules as a save.
  const xml = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" data-sigma-schema="${SCHEMA_VERSION}">`,
    '  <g data-layer="sections" data-name="Sections" data-visible-default="true" data-sort="0">',
    ...pieces,
    '  </g>',
    '</svg>',
  ].join('\n');
  const out = parse(xml);
  sanitize(out, { mode: 'strict' });
  const validation = validate(out);

  return {
    svgText: serialize(out),
    report: {
      sections: bounded.length,
      viewBox: { before: viewBoxBefore, after: viewBox },
      removed,
      dropped,
      warnings,
      validation,
    },
  };
}

function polygonToPath(points) {
  if (points.length < 3) return null;
  const [first, ...rest] = points;
  const segments = [`M${formatNumber(first.x)} ${formatNumber(first.y)}`];
  for (const p of rest) segments.push(`L${formatNumber(p.x)} ${formatNumber(p.y)}`);
  return `${segments.join(' ')} Z`;
}

/**
 * Imports either a Sigma schema-v1 SVG (preserving all layers) or a legacy
 * `data-osasto` section SVG via `legacyImport`.
 *
 * @param {string} svgText
 */
export function importSvgMap(svgText) {
  const doc = parse(svgText);
  const root = doc.documentElement;
  if (root.nodeName === 'svg' && attr(root, 'data-sigma-schema') === SCHEMA_VERSION) {
    const { removed } = sanitize(doc, { mode: 'import' });
    const { changes: repairs } = repairDocument(doc);
    const validation = validate(doc);
    if (validation.errors.length > 0) {
      throw new SvgError(validation.errors[0].message || 'invalid schema 1 SVG', {
        code: 'validation',
      });
    }
    return {
      svgText: serialize(doc),
      isSchema1: true,
      report: {
        schema: Number(SCHEMA_VERSION),
        removed,
        repairs,
        validation,
      },
    };
  }
  return { ...legacyImport(svgText), isSchema1: false };
}

/**
 * Copies the background layer from `existingSvgText` into `nextSvgText` when
 * the incoming SVG has an empty background layer and the existing map has one.
 *
 * @param {string} existingSvgText
 * @param {string} nextSvgText
 * @returns {string}
 */
export function preserveBackgroundLayer(existingSvgText, nextSvgText) {
  const existingDoc = parse(existingSvgText);
  const nextDoc = parse(nextSvgText);
  const findBg = (d) => {
    for (const node of d.documentElement.childNodes) {
      if (node.nodeType === 1 && node.getAttribute('data-layer') === 'background') return node;
    }
    return null;
  };
  const oldBg = findBg(existingDoc);
  const newBg = findBg(nextDoc);
  if (!oldBg) return nextSvgText;

  const hasContent = (bg) => {
    if (bg.getAttribute('data-asset') || bg.getAttribute('data-tileset')) return true;
    for (const ch of bg.childNodes) {
      if (ch.nodeType === 1) return true;
    }
    return false;
  };
  if (!hasContent(oldBg) || (newBg && hasContent(newBg))) return nextSvgText;

  const importedBg = nextDoc.importNode(oldBg, true);
  if (newBg) {
    nextDoc.documentElement.replaceChild(importedBg, newBg);
  } else {
    nextDoc.documentElement.insertBefore(importedBg, nextDoc.documentElement.firstChild);
  }
  return serialize(nextDoc);
}

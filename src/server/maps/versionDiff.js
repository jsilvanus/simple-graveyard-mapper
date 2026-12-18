import { diff, parse, serialize } from '../../shared/svg/index.js';
import { walkElements } from '../../shared/svg/xml.js';

const DRAWABLE_TAGS = new Set(['polygon', 'polyline', 'path', 'circle']);

function elementsById(doc) {
  const elements = new Map();
  for (const element of walkElements(doc.documentElement)) {
    const id = element.getAttribute('id');
    if (id) elements.set(id, element);
  }
  return elements;
}

function uniqueNames(items) {
  return [...new Set(items.filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );
}

function elementLabel(element) {
  const kind = element?.getAttribute('data-kind');
  const section = element?.getAttribute('data-section');
  const line = element?.getAttribute('data-line-label') ?? element?.getAttribute('data-line');
  const name = element?.getAttribute('data-name');
  if (kind === 'section') return { section };
  if (kind === 'line' || kind === 'row') return { section, line };
  if (kind === 'road' || kind === 'pathway') return { feature: name || kind };
  if (kind) return { feature: name ? `${kind} ${name}` : kind };
  return { other: element?.getAttribute('id') || 'map setting' };
}

function describeGroup(ids, doc) {
  const elements = elementsById(doc);
  const sections = [];
  const lines = new Map();
  const features = [];
  const other = [];

  for (const id of ids) {
    const description = elementLabel(elements.get(id));
    if (description.section && !description.line) {
      sections.push(description.section);
    } else if (description.line) {
      const section = description.section || '';
      const values = lines.get(section) ?? [];
      values.push(description.line);
      lines.set(section, values);
    } else if (description.feature) {
      features.push(description.feature);
    } else {
      other.push(description.other);
    }
  }

  const labels = uniqueNames(sections).map((section) => `section ${section}`);
  for (const [section, values] of [...lines].sort(([a], [b]) => a.localeCompare(b))) {
    const prefix = section ? `section ${section}, ` : '';
    labels.push(`${prefix}lines ${uniqueNames(values).join(', ')}`);
  }
  labels.push(...uniqueNames(features));
  labels.push(...uniqueNames(other));
  return labels.length <= 8 ? labels : [...labels.slice(0, 8), `+${labels.length - 8} more`];
}

/**
 * Concise, UI-safe semantic summary for one old/new SVG pair.
 * @param {string} oldSvg
 * @param {string} newSvg
 */
export function summarizeVersionDiff(oldSvg, newSvg) {
  const oldDoc = parse(oldSvg);
  const newDoc = parse(newSvg);
  const changes = diff(oldDoc, newDoc);
  return {
    added: describeGroup(
      changes.added.map(({ id }) => id),
      newDoc,
    ),
    changed: describeGroup(
      changes.changed.map(({ id }) => id),
      newDoc,
    ),
    removed: describeGroup(
      changes.removed.map(({ id }) => id),
      oldDoc,
    ),
  };
}

function paint(element, color, background) {
  if (!DRAWABLE_TAGS.has(element.nodeName)) return;
  element.setAttribute('stroke', color);
  element.setAttribute('fill', background);
  element.setAttribute('fill-opacity', '0.22');
  element.setAttribute('stroke-opacity', '1');
  element.setAttribute('stroke-width', '2');
  element.setAttribute('vector-effect', 'non-scaling-stroke');
  element.setAttribute(
    'style',
    `fill:${background} !important;stroke:${color} !important;fill-opacity:0.22 !important;` +
      'stroke-opacity:1 !important;stroke-width:2 !important;' +
      'vector-effect:non-scaling-stroke !important;',
  );
}

function paintAll(root, stroke, fill, opacity) {
  for (const element of walkElements(root)) {
    if (!DRAWABLE_TAGS.has(element.nodeName)) continue;
    paint(element, stroke, fill);
    element.setAttribute('opacity', String(opacity));
  }
}

function appendChange(root, elements, ids, stroke, fill) {
  for (const id of ids) {
    const source = elements.get(id);
    if (!source || !DRAWABLE_TAGS.has(source.nodeName)) continue;
    const copy = source.cloneNode(true);
    paint(copy, stroke, fill);
    root.appendChild(copy);
  }
}

/**
 * Builds a standalone diff SVG. Unchanged geometry is muted, removed and
 * previous changed geometry is red, and added and new changed geometry is green.
 * @param {string} oldSvg
 * @param {string} newSvg
 */
export function createVersionDiffSvg(oldSvg, newSvg) {
  const oldDoc = parse(oldSvg);
  const newDoc = parse(newSvg);
  const changes = diff(oldDoc, newDoc);
  const root = newDoc.documentElement.cloneNode(true);
  const oldElements = elementsById(oldDoc);
  const newElements = elementsById(newDoc);
  paintAll(root, '#94a3b8', '#cbd5e1', 0.3);

  const removed = changes.removed.map(({ id }) => id);
  const added = changes.added.map(({ id }) => id);
  const changed = changes.changed.map(({ id }) => id);
  appendChange(root, oldElements, [...removed, ...changed], '#dc2626', '#ef4444');
  appendChange(root, newElements, [...added, ...changed], '#16a34a', '#22c55e');
  root.setAttribute('data-diff-map', 'true');
  return serialize({ documentElement: root });
}

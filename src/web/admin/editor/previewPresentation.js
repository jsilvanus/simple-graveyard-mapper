import { pointInPolygon } from '../../../shared/svg/geometry.js';
import { walkElements } from '../../../shared/svg/xml.js';
import { getPoints } from '../core/editOps.js';
import { getPathPoints } from '../core/geometry.js';

export const PREVIEW_DEFAULTS = {
  sections: { color: '#8a8a84', fill: '#d8d4c8', opacity: 0.28, texture: 'none' },
  buildings: { color: '#6b5847', fill: '#b8a28c', opacity: 0.55, texture: 'none' },
  roads: { color: '#75684f', fill: '#b8a88a', opacity: 0.65, texture: 'asphalt' },
  graveLines: { color: '#3b82f6', fill: '#dbeafe', opacity: 0.4, texture: 'none' },
  'feature:area:parkingLot': {
    color: '#676b70',
    fill: '#b8bcc2',
    opacity: 0.65,
    texture: 'asphalt',
  },
  'feature:area:gravel': {
    color: '#77715e',
    fill: '#c8c0a9',
    opacity: 0.6,
    texture: 'gravel',
  },
  'feature:area:rock': { color: '#55514c', fill: '#a7a19a', opacity: 0.6, texture: 'rock' },
  'feature:area:asphalt': {
    color: '#4c5055',
    fill: '#85898d',
    opacity: 0.7,
    texture: 'asphalt',
  },
  'feature:area:grass': { color: '#477548', fill: '#8fbb76', opacity: 0.55, texture: 'grass' },
  'feature:area:bush': { color: '#315d36', fill: '#5f8f54', opacity: 0.6, texture: 'grass' },
  'feature:area:wall': { color: '#4f4944', fill: '#91867b', opacity: 0.7, texture: 'rock' },
  features: { color: '#4f6f52', fill: '#a9c1aa', opacity: 0.55, texture: 'none' },
};

export const PREVIEW_TEXTURES = ['none', 'hatch', 'dots', 'gravel', 'grass', 'asphalt', 'rock'];

export function previewCategory(element) {
  const explicit = element.getAttribute('data-preview-category');
  if (explicit) return explicit;
  const kind = element.getAttribute('data-kind');
  if (kind === 'section') return 'sections';
  if (kind === 'line' || kind === 'row') return 'graveLines';
  if (kind === 'road' || kind === 'pathway') return 'roads';
  if (kind === 'building') return 'buildings';
  if (kind === 'area' && element.getAttribute('data-area-kind')) {
    return `feature:area:${element.getAttribute('data-area-kind')}`;
  }
  return kind ? `feature:${kind}` : null;
}

export function collectPreviewCategories(doc) {
  const found = new Set();
  for (const element of walkElements(doc.documentElement)) {
    const category = previewCategory(element);
    if (category) found.add(category);
  }
  return [
    ...['sections', 'buildings', 'roads', 'graveLines'].filter((kind) => found.has(kind)),
    ...[...found]
      .filter((kind) => !['sections', 'buildings', 'roads', 'graveLines'].includes(kind))
      .sort(),
  ];
}

export function createPreviewState(categories) {
  return Object.fromEntries(
    categories.map((category) => [
      category,
      {
        visible: true,
        ...(PREVIEW_DEFAULTS[category] ?? PREVIEW_DEFAULTS.features),
      },
    ]),
  );
}

function setImportantStyle(element, property, value) {
  const pattern = new RegExp(`(?:^|;)\\s*${property}\\s*:[^;]*(?=;|$)`, 'gi');
  const existing = (element.getAttribute('style') ?? '').replace(pattern, '').trim();
  const suffix = existing && !existing.endsWith(';') ? ';' : '';
  element.setAttribute(
    'style',
    `${existing}${suffix}${property}:${value}${value ? ' !important' : ''};`,
  );
}

export function applyPreviewPresentation(root, state) {
  ensureTextureDefinitions(root, state);
  for (const element of walkElements(root)) {
    const category = previewCategory(element);
    if (!category || !state[category]) continue;
    const presentation = state[category];
    element.setAttribute('display', presentation.visible ? 'inline' : 'none');
    setImportantStyle(
      element,
      'fill',
      presentation.texture === 'none'
        ? presentation.fill
        : `url(#${previewPatternId(presentation.texture, category)})`,
    );
    setImportantStyle(element, 'stroke', presentation.color);
    setImportantStyle(element, 'opacity', String(presentation.opacity));
    setImportantStyle(element, 'vector-effect', 'non-scaling-stroke');
  }

  function ensureTextureDefinitions(root, state) {
    let defs = [...root.childNodes].find(
      (node) =>
        node.nodeType === 1 &&
        node.nodeName === 'defs' &&
        node.getAttribute('id') === 'preview-textures',
    );
    if (!defs) {
      defs = root.ownerDocument.createElementNS(root.namespaceURI, 'defs');
      defs.setAttribute('id', 'preview-textures');
      root.insertBefore(defs, root.firstChild);
    }
    while (defs.firstChild) defs.removeChild(defs.firstChild);
    for (const [category, presentation] of Object.entries(state)) {
      if (presentation.texture === 'none') continue;
      defs.appendChild(texturePattern(root.ownerDocument, category, presentation));
    }
  }

  function texturePattern(doc, category, presentation) {
    const NS = 'http://www.w3.org/2000/svg';
    const pattern = doc.createElementNS(NS, 'pattern');
    pattern.setAttribute('id', previewPatternId(presentation.texture, category));
    pattern.setAttribute('patternUnits', 'userSpaceOnUse');
    const size = presentation.texture === 'hatch' ? 8 : 12;
    pattern.setAttribute('width', String(size));
    pattern.setAttribute('height', String(size));
    const base = doc.createElementNS(NS, 'rect');
    base.setAttribute('width', '100%');
    base.setAttribute('height', '100%');
    base.setAttribute('fill', presentation.fill);
    pattern.appendChild(base);

    if (presentation.texture === 'hatch') {
      for (const line of [
        patternLine(doc, 0, size, size, 0, presentation.color, 1),
        patternLine(doc, -2, 2, 2, -2, presentation.color, 1),
        patternLine(doc, size - 2, size + 2, size + 2, size - 2, presentation.color, 1),
      ]) {
        pattern.appendChild(line);
      }
    } else if (presentation.texture === 'dots' || presentation.texture === 'gravel') {
      for (const [x, y, radius] of presentation.texture === 'dots'
        ? [
            [3, 3, 1.2],
            [9, 9, 1.2],
          ]
        : [
            [2, 4, 0.8],
            [8, 2, 1],
            [10, 8, 0.7],
            [5, 10, 0.9],
          ]) {
        const dot = doc.createElementNS(NS, 'circle');
        dot.setAttribute('cx', String(x));
        dot.setAttribute('cy', String(y));
        dot.setAttribute('r', String(radius));
        dot.setAttribute('fill', presentation.color);
        dot.setAttribute('opacity', '0.55');
        pattern.appendChild(dot);
      }
    } else {
      pattern.appendChild(
        patternLine(
          doc,
          0,
          presentation.texture === 'grass' ? 10 : 8,
          presentation.texture === 'grass' ? 3 : 8,
          0,
          presentation.color,
          presentation.texture === 'grass' ? 1 : 0.7,
        ),
      );
      if (presentation.texture === 'asphalt') {
        pattern.appendChild(patternLine(doc, 5, 12, 12, 9, presentation.color, 0.5));
      } else if (presentation.texture === 'rock') {
        pattern.appendChild(patternLine(doc, 0, 5, 6, 9, presentation.color, 0.7));
      } else {
        pattern.appendChild(patternLine(doc, 6, 12, 10, 6, presentation.color, 0.8));
      }
    }
    return pattern;
  }

  function patternLine(doc, x1, y1, x2, y2, color, opacity) {
    const line = doc.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', String(x1));
    line.setAttribute('y1', String(y1));
    line.setAttribute('x2', String(x2));
    line.setAttribute('y2', String(y2));
    line.setAttribute('stroke', color);
    line.setAttribute('stroke-width', String(opacity));
    line.setAttribute('opacity', String(opacity));
    return line;
  }

  function previewPatternId(texture, category) {
    return `preview-${texture}-${category.replace(/[^a-z0-9_-]/gi, '-')}`;
  }
}

export function applyPreviewLineStyles(root, sectionStyle, graveStyle) {
  const dashes = { solid: '', dashed: '8 5', dotted: '2 4' };
  for (const element of walkElements(root)) {
    const category = previewCategory(element);
    if (category === 'sections') {
      setImportantStyle(element, 'stroke-dasharray', dashes[sectionStyle]);
    } else if (category === 'graveLines') {
      setImportantStyle(element, 'stroke-dasharray', dashes[graveStyle]);
    }
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Signed distance from `point` to the polygon edge: positive inside, negative
 * outside.
 * @param {{x:number,y:number}} point
 * @param {{x:number,y:number}[]} points
 * @returns {number}
 */
function signedEdgeDistance(point, points) {
  let minSq = Infinity;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[j];
    const b = points[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq === 0
        ? 0
        : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq));
    const px = a.x + t * dx - point.x;
    const py = a.y + t * dy - point.y;
    minSq = Math.min(minSq, px * px + py * py);
  }
  const inside = pointInPolygon(point, points);
  return (inside ? 1 : -1) * Math.sqrt(minSq);
}

/**
 * Pole of inaccessibility: the point inside a (possibly irregular or concave)
 * polygon that is farthest from its edges. Returns the point and that inscribed
 * radius, so a label centred there with a radius no larger than `radius` stays
 * inside the shape.
 * @param {{x:number,y:number}[]} points
 * @param {number} [precision]
 * @returns {{x:number,y:number,radius:number} | null}
 */
export function polygonPole(points, precision = 0.5) {
  if (points.length < 3) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const width = maxX - minX;
  const height = maxY - minY;
  const cellSize = Math.min(width, height);
  if (!(cellSize > 0)) return null;

  const makeCell = (x, y, h) => {
    const d = signedEdgeDistance({ x, y }, points);
    return { x, y, h, d, max: d + h * Math.SQRT2 };
  };
  let h = cellSize / 2;
  const cells = [];
  for (let x = minX; x < maxX; x += cellSize) {
    for (let y = minY; y < maxY; y += cellSize) cells.push(makeCell(x + h, y + h, h));
  }
  const centroid = {
    x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
    y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
  };
  let best = makeCell(centroid.x, centroid.y, 0);
  const box = makeCell((minX + maxX) / 2, (minY + maxY) / 2, 0);
  if (box.d > best.d) best = box;

  // Bounded refinement: stop when no remaining cell can beat the best by `precision`.
  for (let guard = 0; cells.length > 0 && guard < 4000; guard++) {
    cells.sort((a, b) => b.max - a.max);
    const cell = cells.shift();
    if (cell.d > best.d) best = cell;
    if (cell.max - best.d <= precision) continue;
    h = cell.h / 2;
    cells.push(
      makeCell(cell.x - h, cell.y - h, h),
      makeCell(cell.x + h, cell.y - h, h),
      makeCell(cell.x - h, cell.y + h, h),
      makeCell(cell.x + h, cell.y + h, h),
    );
  }
  return { x: best.x, y: best.y, radius: best.d };
}

/**
 * Largest font size at which `text` fits inside a circle of `radius`,
 * capped at `maxFont`. Glyphs are approximated as 0.6 em wide, 0.72 em tall.
 * @param {string} text
 * @param {number} radius
 * @param {number} maxFont
 * @returns {number}
 */
export function fitSectionFontSize(text, radius, maxFont) {
  const n = Math.max(1, text.length);
  const halfWidth = 0.3 * n;
  const halfHeight = 0.36;
  const fit = (0.9 * radius) / Math.sqrt(halfWidth * halfWidth + halfHeight * halfHeight);
  return Math.max(0, Math.min(fit, maxFont));
}

/**
 * Builds the "simple map" section numbers: one text per section, placed at the
 * section's pole of inaccessibility and sized so the number stays inside it.
 * The group is created in `doc`; the caller imports or appends it.
 * @param {Document} doc
 * @returns {Element}
 */
export function buildSectionNumberGroup(doc) {
  const group = doc.createElementNS(SVG_NS, 'g');
  group.setAttribute('id', 'preview-section-numbers');
  group.setAttribute('data-layer', 'preview-section-numbers');
  group.setAttribute('pointer-events', 'none');
  const vb = (doc.documentElement.getAttribute('viewBox') ?? '0 0 1000 1000')
    .split(/\s+/)
    .map(Number);
  const maxFont = Math.max(vb[2] || 1000, vb[3] || 1000) / 14;
  for (const node of walkElements(doc.documentElement)) {
    if (node.getAttribute('data-kind') !== 'section') continue;
    const text = node.getAttribute('data-section') ?? '';
    if (!text) continue;
    const points = node.nodeName === 'path' ? getPathPoints(node) : getPoints(node);
    const pole = polygonPole(points);
    if (!pole) continue;
    const fontSize = fitSectionFontSize(text, pole.radius, maxFont);
    if (!(fontSize > 0)) continue;
    const label = doc.createElementNS(SVG_NS, 'text');
    label.setAttribute('x', String(pole.x));
    label.setAttribute('y', String(pole.y + 0.36 * fontSize));
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('font-size', String(fontSize));
    label.setAttribute('font-weight', '700');
    label.setAttribute('fill', '#1b1b1b');
    label.setAttribute('stroke', '#ffffff');
    label.setAttribute('stroke-width', String(fontSize * 0.14));
    label.setAttribute('stroke-linejoin', 'round');
    label.setAttribute('paint-order', 'stroke');
    label.setAttribute('class', 'preview-section-number');
    label.textContent = text;
    group.appendChild(label);
  }
  return group;
}

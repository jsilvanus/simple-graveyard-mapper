import { FEATURE_KINDS } from './schema.js';
import { bbox, parsePoints, pathBounds } from './geometry.js';
import { attr, childElements, walkElements } from './xml.js';

const POSITIVE_INT = /^[1-9]\d*$/;
const INDEX = /^(?:0|[1-9]\d*)$/;

/**
 * Derived index of a document: plain objects shaped like the database rows the
 * server keeps. The SVG stays the source of truth; this is rebuilt on publish.
 *
 * Only what `index` can read from the document is returned. Invalid values
 * come back as `null` and `validate` reports them.
 *
 * @param {any} doc
 * @returns {{
 *   layers: Array<Record<string, unknown>>,
 *   sections: Array<Record<string, unknown>>,
 *   lines: Array<Record<string, unknown>>,
 *   gravePoints: Array<{ id: string | null, section: string | null, line: number | null, place: number | null, slot: string | null, x: number | null, y: number | null }>,
 *   features: Array<Record<string, unknown>>,
 * }}
 */
export function index(doc) {
  const root = doc.documentElement;
  const out = { layers: [], sections: [], lines: [], gravePoints: [], features: [] };

  for (const layerEl of childElements(root)) {
    const layer = attr(layerEl, 'data-layer');
    if (layer === null) continue;
    const entry = {
      layer,
      name: attr(layerEl, 'data-name') ?? layer,
      visibleDefault: attr(layerEl, 'data-visible-default') === 'true',
      sort: toNumber(attr(layerEl, 'data-sort')) ?? 0,
    };
    if (layer === 'background') {
      const childItems = childElements(layerEl)
        .filter((el) => el.nodeName === 'g')
        .map((el) => ({
          id: attr(el, 'id'),
          name: attr(el, 'data-name'),
          asset: attr(el, 'data-asset'),
          tileset: attr(el, 'data-tileset'),
          dx: toNumber(attr(el, 'data-dx')) ?? 0,
          dy: toNumber(attr(el, 'data-dy')) ?? 0,
          scale: toNumber(attr(el, 'data-scale')) ?? 1,
          opacity: toNumber(attr(el, 'data-opacity')) ?? 1,
          visibleDefault: attr(el, 'data-visible-default') !== 'false',
        }));
      const rootAsset = attr(layerEl, 'data-asset');
      const rootTileset = attr(layerEl, 'data-tileset');
      const backgrounds =
        childItems.length > 0
          ? childItems
          : rootAsset || rootTileset
            ? [
                {
                  id: attr(layerEl, 'id'),
                  name: attr(layerEl, 'data-name'),
                  asset: rootAsset,
                  tileset: rootTileset,
                  dx: toNumber(attr(layerEl, 'data-dx')) ?? 0,
                  dy: toNumber(attr(layerEl, 'data-dy')) ?? 0,
                  scale: toNumber(attr(layerEl, 'data-scale')) ?? 1,
                  opacity: toNumber(attr(layerEl, 'data-opacity')) ?? 1,
                  visibleDefault: entry.visibleDefault,
                },
              ]
            : [];
      const primary = backgrounds[0] ?? null;
      Object.assign(entry, {
        asset: primary?.asset ?? rootAsset,
        tileset: primary?.tileset ?? rootTileset,
        dx: primary?.dx ?? toNumber(attr(layerEl, 'data-dx')) ?? 0,
        dy: primary?.dy ?? toNumber(attr(layerEl, 'data-dy')) ?? 0,
        scale: primary?.scale ?? toNumber(attr(layerEl, 'data-scale')) ?? 1,
        opacity: primary?.opacity ?? toNumber(attr(layerEl, 'data-opacity')) ?? 1,
        backgrounds,
      });
    }
    out.layers.push(entry);

    for (const el of walkElements(layerEl)) {
      const kind = attr(el, 'data-kind');
      if (kind === null) continue;
      const id = attr(el, 'id');
      if (kind === 'section') out.sections.push(sectionRow(el, id));
      else if (kind === 'line' || kind === 'row') out.lines.push(lineRow(el, id));
      else if (kind === 'grave') out.gravePoints.push(graveRow(el, id));
      else if (FEATURE_KINDS.includes(kind)) out.features.push(featureRow(el, id, kind, layer));
    }
  }
  return out;
}

/**
 * The row, pair or pieces for a (section, line) key, for `estimatePlace`. A single
 * row is returned as is. Two or more single rows on one line (pieces, each with
 * its own place range) become `{ pieces, section, line }`. A split pair becomes
 * `{ pair: true, section, line, a, b }`.
 * @param {Array<Record<string, any>>} lines the `lines` array from `index`
 * @param {string} section
 * @param {number} line
 * @returns {Record<string, any> | null}
 */
export function pairRows(lines, section, line) {
  const rows = lines.filter((r) => r.section === section && r.line === line);
  if (rows.length === 0) return null;
  const singles = rows.filter((r) => r.side === 'single');
  if (singles.length === 1) return singles[0];
  if (singles.length >= 2) return { pieces: singles, section, line };
  return {
    pair: true,
    section,
    line,
    a: rows.find((r) => r.side === 'a') ?? null,
    b: rows.find((r) => r.side === 'b') ?? null,
  };
}

function sectionRow(el, id) {
  const points = attr(el, 'points');
  const d = attr(el, 'd');
  const parsed = points !== null ? parsePoints(points) : null;
  return {
    id,
    layer: 'sections',
    section: attr(el, 'data-section'),
    tag: el.nodeName,
    points: parsed,
    d,
    bbox: parsed ? bbox(parsed) : d !== null ? safeBounds(d) : null,
  };
}

function lineRow(el, id) {
  const midline = parsePoints(attr(el, 'data-midline'));
  return {
    id,
    layer: 'lines',
    section: attr(el, 'data-section'),
    line: toPositiveInt(attr(el, 'data-line')),
    side: attr(el, 'data-side'),
    points: parsePoints(attr(el, 'points')),
    start: toIndex(attr(el, 'data-start')),
    end: toIndex(attr(el, 'data-end')),
    count: toPositiveInt(attr(el, 'data-grave-count')),
    midline: midline.length === 2 ? midline : null,
    placeFrom: toPositiveInt(attr(el, 'data-place-from')),
    placeTo: toPositiveInt(attr(el, 'data-place-to')),
  };
}

function graveRow(el, id) {
  return {
    id,
    layer: 'graves',
    section: attr(el, 'data-section'),
    line: toPositiveInt(attr(el, 'data-line')),
    place: toPositiveInt(attr(el, 'data-grave')),
    slot: attr(el, 'data-slot'),
    x: toNumber(attr(el, 'cx')),
    y: toNumber(attr(el, 'cy')),
  };
}

function featureRow(el, id, kind, layer) {
  const points = attr(el, 'points');
  return {
    id,
    layer,
    kind,
    feature: attr(el, 'data-feature'),
    name: attr(el, 'data-name'),
    tag: el.nodeName,
    points: points !== null ? parsePoints(points) : null,
    d: attr(el, 'd'),
    cx: toNumber(attr(el, 'cx')),
    cy: toNumber(attr(el, 'cy')),
    r: toNumber(attr(el, 'r')),
  };
}

function safeBounds(d) {
  try {
    return pathBounds(d);
  } catch {
    return null;
  }
}

function toNumber(text) {
  if (text === null || text.trim() === '') return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

function toPositiveInt(text) {
  return text !== null && POSITIVE_INT.test(text) ? Number(text) : null;
}

function toIndex(text) {
  return text !== null && INDEX.test(text) ? Number(text) : null;
}

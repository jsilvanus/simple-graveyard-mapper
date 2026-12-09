/**
 * Schema constants for the Sigma SVG map model (section 3 of the implementation
 * plan). Everything else in the core reads its allowlists and layer kinds from
 * here so the rules live in one place.
 */

export const SCHEMA_VERSION = '1';

/** The only namespace the root <svg> may declare. */
export const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/** Deepest element nesting accepted (the root counts as level 1). */
export const MAX_ELEMENT_DEPTH = 32;

/** Fixed layer kinds, one `<g data-layer>` each, as direct children of `<svg>`. */
export const LAYER_KINDS = [
  'background',
  'sections',
  'roads',
  'pathways',
  'lines',
  'graves',
  'buildings',
  'trees',
  'statues',
  'paths',
  'areas',
];

/** Feature `data-kind` values; they carry names and geometry, text lives in the DB. */
export const FEATURE_KINDS = [
  'building',
  'tree',
  'statue',
  'path',
  'area',
  'waterSource',
  'trashCan',
  'infoScreen',
];

/** Which layer a drawn element with a given `data-kind` must sit in. */
export const KIND_LAYER = {
  section: 'sections',
  road: 'roads',
  pathway: 'pathways',
  line: 'lines',
  grave: 'graves',
  building: 'buildings',
  tree: 'trees',
  statue: 'statues',
  path: 'paths',
  area: 'areas',
  waterSource: 'buildings',
  trashCan: 'buildings',
  infoScreen: 'buildings',
};

/** Elements that draw something (and therefore need a `data-kind`). */
export const DRAWN_ELEMENTS = ['polygon', 'polyline', 'path', 'circle'];

/** Every element the SVG may contain. */
export const ALLOWED_ELEMENTS = [
  'svg',
  'g',
  'polygon',
  'polyline',
  'path',
  'circle',
  'title',
  'desc',
];

/** Elements whose text content is allowed. */
export const TEXT_ELEMENTS = ['title', 'desc'];

/** Plain attributes allowed on any allowed element. */
export const ALLOWED_ATTRIBUTES = [
  'id',
  'points',
  'd',
  'cx',
  'cy',
  'r',
  'class',
  'viewBox',
  'width',
  'height',
  'xmlns',
];

/** The `data-*` attributes the schema defines. Any other `data-*` is refused. */
export const DATA_ATTRIBUTES = [
  'data-sigma-schema',
  'data-layer',
  'data-name',
  'data-visible-default',
  'data-sort',
  'data-asset',
  'data-tileset',
  'data-dx',
  'data-dy',
  'data-scale',
  'data-opacity',
  'data-kind',
  'data-section',
  'data-line',
  'data-side',
  'data-start',
  'data-end',
  'data-grave-count',
  'data-midline',
  'data-place-from',
  'data-place-to',
  'data-grave',
  'data-slot',
  'data-feature',
  'data-id',
];

/** Attributes whose numbers are rounded to 2 decimals on parse and serialize. */
export const NUMERIC_ATTRIBUTES = ['points', 'd', 'cx', 'cy', 'r'];

export const LINE_SIDES = ['single', 'a', 'b'];
export const SLOTS = ['a', 'b'];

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
  'rows',
  'lines', // legacy: use 'rows' for new elements
  'graves',
  'buildings',
  'trees',
  'statues',
  'areas',
  'paths', // legacy: use 'areas' for new elements
  'notes',
];

/** Feature `data-kind` values; they carry names and geometry, text lives in the DB. */
export const FEATURE_KINDS = [
  'building',
  'tree',
  'statue',
  'area',
  'waterSource',
  'trashCan',
  'infoScreen',
  'note',
  'path', // legacy: use 'area' for new elements
];

/** Which layer a drawn element with a given `data-kind` must sit in. */
export const KIND_LAYER = {
  section: 'sections',
  road: 'roads',
  pathway: 'pathways',
  row: 'rows',
  line: 'lines', // legacy
  grave: 'graves',
  building: 'buildings',
  tree: 'trees',
  statue: 'statues',
  area: 'areas',
  path: 'paths', // legacy
  waterSource: 'buildings',
  trashCan: 'buildings',
  infoScreen: 'buildings',
  note: 'notes',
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
  'data-line-label',
  'data-side',
  'data-start',
  'data-end',
  'data-entry-edge',
  'data-ends',
  'data-headstone-edge',
  'data-grave-count',
  'data-grave-widths',
  'data-midline',
  'data-curve-handles',
  'data-shape-points',
  'data-curve-edges',
  'data-road-profile',
  'data-road-edge-curves',
  'data-road-width',
  'data-road-width-left',
  'data-road-width-right',
  'data-road-confidence',
  'data-road-network',
  'data-derived-role',
  'data-source-road',
  'data-place-from',
  'data-place-to',
  'data-grave',
  'data-slot',
  'data-feature',
  'data-area-kind',
  'data-id',
  'data-color',
  'data-note',
  'data-meters-per-unit',
  'data-north-bearing',
  'data-gps-origin-x',
  'data-gps-origin-y',
  'data-gps-origin-lat',
  'data-gps-origin-lon',
  'data-entry-line',
  'data-headstone-line-segment',
];

/** Attributes whose numbers are rounded to 2 decimals on parse and serialize. */
export const NUMERIC_ATTRIBUTES = ['points', 'd', 'cx', 'cy', 'r'];

export const LINE_SIDES = ['single', 'a', 'b'];
export const SLOTS = ['a', 'b'];
export const MAP_AREA_KINDS = ['parkingLot', 'gravel', 'rock', 'asphalt', 'grass', 'bush', 'wall'];

/**
 * Public API of the isomorphic SVG core: pure functions, no Node built-ins, no
 * database and no HTTP. Runs in Node and in the browser bundle.
 */
export { SvgError } from './errors.js';
export {
  LAYER_KINDS,
  FEATURE_KINDS,
  KIND_LAYER,
  SCHEMA_VERSION,
  ALLOWED_ELEMENTS,
  MAX_ELEMENT_DEPTH,
  SVG_NAMESPACE,
} from './schema.js';
export { parse, serialize, MAX_SVG_BYTES } from './parse.js';
export { sanitize } from './sanitize.js';
export { validate } from './validate.js';
export { index, pairRows } from './indexer.js';
export {
  parsePoints,
  edgeMidpoint,
  centreLine,
  estimatePlace,
  pointInPolygon,
  bbox,
  findOverlaps,
  polygonsOverlap,
  slicePolygon,
  splitPolygon,
  pathBounds,
  parsePathCommands,
} from './geometry.js';
export { parseGraveCode, formatGraveCode } from './graveCode.js';
export { getGraveLayout, loadGraveWidthsFromRow, rowGraves } from './graveLayout.js';
export { placeRange } from './placeRange.js';
export { diff } from './diff.js';
export { importSvgMap, legacyImport, preserveBackgroundLayer } from './legacy.js';
export { publicView } from './publicView.js';

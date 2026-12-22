import { repairDocument } from '../../shared/svg/repair.js';
import { createHash } from 'node:crypto';
import {
  LAYER_KINDS,
  SCHEMA_VERSION,
  SVG_NAMESPACE,
  SvgError,
  parse,
  sanitize,
  serialize,
  validate,
} from '../../shared/svg/index.js';
import { HttpError } from '../middleware/errors.js';

/** The empty schema 1 map a graveyard starts from: every layer group present. */
export function emptyMapSvg() {
  const layers = LAYER_KINDS.map(
    (layer, sort) =>
      `  <g data-layer="${layer}" data-name="${layer}" data-visible-default="true" data-sort="${sort}"/>`,
  );
  return `<svg xmlns="${SVG_NAMESPACE}" viewBox="0 0 1000 1000" data-sigma-schema="${SCHEMA_VERSION}">\n${layers.join('\n')}\n</svg>\n`;
}

/**
 * Turns an SVG core failure into a 400 that lists what was wrong.
 * @param {unknown} err
 * @returns {never}
 */
export function rethrowSvgError(err) {
  if (err instanceof SvgError) {
    throw new HttpError(400, err.message, {
      details: { code: err.code, violations: err.violations },
    });
  }
  throw err;
}

/**
 * Parses, sanitizes (strict) and validates an uploaded or stored SVG. Save and
 * publish both use it. Validation errors are returned, not thrown: whether they
 * block a save is the caller's decision.
 *
 * @param {string} svgText
 * @returns {{ doc: any, text: string, validation: { errors: any[], warnings: any[] } }}
 */
export function prepareSvg(svgText) {
  try {
    const doc = parse(svgText);
    // Repair first: the strict allowlist refuses a transform, so a stored
    // group transform must be folded away before the save is checked.
    const { changes: repairs } = repairDocument(doc);
    sanitize(doc, { mode: 'strict' });
    return { doc, text: serialize(doc), validation: validate(doc), repairs };
  } catch (err) {
    return rethrowSvgError(err);
  }
}

/**
 * Parses an already-stored (canonical) SVG and validates it.
 * @param {string} svgText
 */
export function inspectStored(svgText) {
  const doc = parse(svgText);
  // Stored drafts from before the repair rules still get their fixes applied
  // here, so the check page and publish see the same document.
  const { changes: repairs } = repairDocument(doc);
  return { doc, validation: validate(doc), repairs };
}

/** @param {string} text @returns {string} lowercase hex SHA-256 */
export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

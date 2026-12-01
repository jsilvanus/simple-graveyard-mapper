/**
 * Grave codes: canonical form `section.line.place[.slot]`, for example
 * `II.12.7.a`.
 *
 * - section: a Roman numeral or an imported legacy label, `[A-Za-z0-9]+`
 * - line and place: positive integers without leading zeros
 * - slot: `a` (upper) or `b` (lower), lowercase only, optional
 *
 * Source notations are mapped to this form by import adapters, not here.
 * Errors are returned as values: `{ ok: false, error, message }`, where `error`
 * is one of `not_a_string`, `format`, `section`, `line`, `place`, `slot`.
 */

const SECTION = /^[A-Za-z0-9]+$/;
const POSITIVE_INT = /^[1-9]\d*$/;
const CODE = /^([A-Za-z0-9]+)\.([1-9]\d*)\.([1-9]\d*)(?:\.([ab]))?$/;

/**
 * @param {unknown} input
 * @returns {{ ok: true, value: { section: string, line: number, place: number, slot: 'a' | 'b' | null } } | { ok: false, error: string, message: string }}
 */
export function parseGraveCode(input) {
  if (typeof input !== 'string') {
    return fail('not_a_string', 'grave code must be a string');
  }
  const m = CODE.exec(input);
  if (m) {
    return {
      ok: true,
      value: { section: m[1], line: Number(m[2]), place: Number(m[3]), slot: m[4] ?? null },
    };
  }
  const parts = input.split('.');
  if (parts.length < 3 || parts.length > 4) {
    return fail(
      'format',
      'grave code must look like section.line.place or section.line.place.slot',
    );
  }
  const [section, line, place, slot] = parts;
  if (!SECTION.test(section))
    return fail('section', 'section must be a Roman numeral or a letter-digit label');
  if (!POSITIVE_INT.test(line))
    return fail('line', 'line must be a positive integer without leading zeros');
  if (!POSITIVE_INT.test(place))
    return fail('place', 'place must be a positive integer without leading zeros');
  if (slot !== undefined) return fail('slot', 'slot must be a or b');
  return fail('format', 'grave code is malformed');
}

/**
 * @param {{ section: string, line: number, place: number, slot?: 'a' | 'b' | null }} value
 * @returns {{ ok: true, value: string } | { ok: false, error: string, message: string }}
 */
export function formatGraveCode(value) {
  if (!value || typeof value !== 'object') {
    return fail('format', 'grave code value must be an object');
  }
  const { section, line, place, slot = null } = value;
  if (typeof section !== 'string' || !SECTION.test(section)) {
    return fail('section', 'section must be a Roman numeral or a letter-digit label');
  }
  if (!Number.isInteger(line) || line < 1) return fail('line', 'line must be a positive integer');
  if (!Number.isInteger(place) || place < 1)
    return fail('place', 'place must be a positive integer');
  if (slot !== null && slot !== 'a' && slot !== 'b') return fail('slot', 'slot must be a or b');
  return { ok: true, value: `${section}.${line}.${place}${slot ? `.${slot}` : ''}` };
}

function fail(error, message) {
  return { ok: false, error, message };
}

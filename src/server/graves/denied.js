/**
 * Deny-list matching. A denied code without a slot (`II.12.7`) also covers its
 * two slots (`II.12.7.a`, `II.12.7.b`); a denied code with a slot covers only
 * that slot. Everything that blocks, hides or filters by the deny list goes
 * through these helpers, so the rule lives in one place.
 */

const SLOTS = ['a', 'b'];

/**
 * Codes that would be covered by a denied code.
 *
 * @param {string} deniedCode canonical code, with or without a slot
 * @returns {string[]}
 */
export function codesCoveredBy(deniedCode) {
  const parts = deniedCode.split('.');
  if (parts.length === 3) return [deniedCode, ...SLOTS.map((slot) => `${deniedCode}.${slot}`)];
  return [deniedCode];
}

/**
 * Denied codes that would cover a grave code: the code itself, and for a
 * slotted code also the code without its slot.
 *
 * @param {string} graveCode canonical code, with or without a slot
 * @returns {string[]}
 */
export function denyKeysFor(graveCode) {
  const parts = graveCode.split('.');
  if (parts.length === 4) return [graveCode, parts.slice(0, 3).join('.')];
  return [graveCode];
}

/**
 * @param {Set<string>} denied set of denied canonical codes
 * @param {string} graveCode
 * @returns {boolean}
 */
export function isDenied(denied, graveCode) {
  return denyKeysFor(graveCode).some((key) => denied.has(key));
}

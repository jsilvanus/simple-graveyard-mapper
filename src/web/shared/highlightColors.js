// Highlight colours of the public map: the three levels, the built-in defaults,
// the value check, and the visitor's own choice kept in this browser.

/** Built-in highlight colours. The graveyard's defaults and the visitor's choice override them. */
export const HIGHLIGHT_BUILTIN = { section: '#0072b2', line: '#e69f00', grave: '#b3261e' };
export const HIGHLIGHT_KEYS = /** @type {const} */ (['section', 'line', 'grave']);
export const COLOR_STORAGE_KEY = 'sigma.highlightColors';
const HEX = /^#[0-9a-fA-F]{6}$/;

/**
 * The valid colours of a value, keyed by level. Anything else is left out.
 * @param {unknown} value
 * @returns {Record<string, string>}
 */
export function pickColorDefaults(value) {
  const out = {};
  if (!value || typeof value !== 'object') return out;
  for (const key of HIGHLIGHT_KEYS) {
    const colour = /** @type {Record<string, unknown>} */ (value)[key];
    if (typeof colour === 'string' && HEX.test(colour)) out[key] = colour;
  }
  return out;
}

/**
 * The visitor's colours from storage. Unknown or broken values are ignored.
 * @param {Storage | undefined} storage
 * @returns {Record<string, string>}
 */
export function loadColorChoices(storage = globalThis.localStorage) {
  try {
    return pickColorDefaults(JSON.parse(storage?.getItem(COLOR_STORAGE_KEY) ?? 'null'));
  } catch {
    return {};
  }
}

/**
 * Keeps the visitor's colours; an empty set clears the storage key.
 * @param {Record<string, string>} choices
 * @param {Storage | undefined} storage
 */
export function saveColorChoices(choices, storage = globalThis.localStorage) {
  try {
    if (Object.keys(choices).length === 0) storage?.removeItem(COLOR_STORAGE_KEY);
    else storage?.setItem(COLOR_STORAGE_KEY, JSON.stringify(choices));
  } catch {
    // Storage can be full or blocked; the colours then last for this visit only.
  }
}

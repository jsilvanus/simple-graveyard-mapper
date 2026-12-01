/**
 * Small DOM helpers over the xmldom tree. Kept separate so that every module
 * walks and reads the document the same way.
 */

/**
 * @param {any} el
 * @returns {any[]} element children only, in document order
 */
export function childElements(el) {
  return Array.from(el.childNodes).filter((node) => node.nodeType === 1);
}

/**
 * Depth-first walk over every element below `el` (not including `el`).
 * @param {any} el
 * @returns {Generator<any>}
 */
export function* walkElements(el) {
  for (const child of childElements(el)) {
    yield child;
    yield* walkElements(child);
  }
}

/**
 * @param {any} el
 * @param {string} name
 * @returns {string | null} the attribute value, or null when absent
 */
export function attr(el, name) {
  return el.hasAttribute(name) ? el.getAttribute(name) : null;
}

/**
 * @param {any} el
 * @returns {string[]} the attribute names of an element
 */
export function attributeNames(el) {
  const names = [];
  for (let i = 0; i < el.attributes.length; i++) {
    names.push(el.attributes.item(i).name);
  }
  return names;
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function isBlank(text) {
  return /^\s*$/.test(text);
}

/**
 * @param {string} text
 * @returns {string}
 */
export function escapeText(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * @param {string} text
 * @returns {string}
 */
export function escapeAttr(text) {
  return escapeText(text).replace(/"/g, '&quot;');
}

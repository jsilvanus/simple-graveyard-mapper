import { DOMParser } from '@xmldom/xmldom';
import { SvgError } from './errors.js';
import { MAX_ELEMENT_DEPTH, NUMERIC_ATTRIBUTES } from './schema.js';
import { normalizeNumbers } from './numbers.js';
import { attributeNames, escapeAttr, escapeText, isBlank, walkElements } from './xml.js';

/** Largest accepted input, in UTF-8 bytes. */
export const MAX_SVG_BYTES = 5 * 1024 * 1024;

const DECLARATION = /<!\s*(?:DOCTYPE|ENTITY)\b/i;

const PARSE_ERRORS = (level, message) => {
  if (level !== 'warning') {
    throw new SvgError(`invalid XML: ${message}`, { code: 'xml' });
  }
};

/**
 * Refuses input that is too large or declares a DOCTYPE or entities.
 * @param {unknown} svgText
 */
export function assertSafeSvgText(svgText) {
  if (typeof svgText !== 'string') {
    throw new SvgError('SVG input must be a string', { code: 'input' });
  }
  if (new TextEncoder().encode(svgText).byteLength > MAX_SVG_BYTES) {
    throw new SvgError('SVG input is larger than 5 MB', { code: 'too_large' });
  }
  if (DECLARATION.test(svgText)) {
    throw new SvgError('DOCTYPE and entity declarations are refused', { code: 'doctype' });
  }
}

/**
 * Parses SVG text into a DOM document. Numeric attributes are normalised
 * (2-decimal rounding), so a parsed document is already in canonical form.
 * @param {string} svgText
 * @returns {any} xmldom Document
 */
export function parse(svgText) {
  assertSafeSvgText(svgText);
  let doc;
  try {
    doc = new DOMParser({ onError: PARSE_ERRORS }).parseFromString(svgText, 'image/svg+xml');
  } catch (error) {
    if (error instanceof SvgError) throw error;
    throw new SvgError(`invalid XML: ${error.message}`, { code: 'xml' });
  }
  if (!doc || !doc.documentElement) {
    throw new SvgError('SVG input has no root element', { code: 'xml' });
  }
  assertNestingWithinLimit(doc.documentElement);
  for (const el of walkElements(doc.documentElement)) {
    normalizeElement(el);
  }
  normalizeElement(doc.documentElement);
  return doc;
}

/**
 * Refuses documents nested deeper than MAX_ELEMENT_DEPTH. Walks the tree with
 * an explicit stack, so the check itself cannot overflow the call stack.
 * @param {any} root
 */
export function assertNestingWithinLimit(root) {
  const stack = [[root, 1]];
  while (stack.length > 0) {
    const [el, depth] = stack.pop();
    if (depth > MAX_ELEMENT_DEPTH) {
      throw new SvgError(`elements nested deeper than ${MAX_ELEMENT_DEPTH} levels are refused`, {
        code: 'too_deep',
      });
    }
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 1) stack.push([child, depth + 1]);
    }
  }
}

/**
 * @param {string} name
 * @param {string} value
 * @returns {string}
 */
export function normalizeAttribute(name, value) {
  return NUMERIC_ATTRIBUTES.includes(name) ? normalizeNumbers(value) : value;
}

function normalizeElement(el) {
  for (const name of attributeNames(el)) {
    if (!NUMERIC_ATTRIBUTES.includes(name)) continue;
    const before = el.getAttribute(name);
    const after = normalizeNumbers(before);
    if (after !== before) el.setAttribute(name, after);
  }
}

/**
 * Writes the document in a stable form: attributes sorted by name, numbers
 * rounded, two-space indentation, one trailing newline. Comments and
 * processing instructions are dropped. `serialize(parse(serialize(doc)))`
 * equals `serialize(doc)`.
 * @param {any} doc
 * @returns {string}
 */
export function serialize(doc) {
  return `${serializeElement(doc.documentElement, 0)}\n`;
}

function serializeElement(el, depth) {
  const pad = '  '.repeat(depth);
  const attrs = attributeNames(el)
    .map((name) => ({ name, value: normalizeAttribute(name, el.getAttribute(name)) }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const open = `<${el.nodeName}${attrs.map((a) => ` ${a.name}="${escapeAttr(a.value)}"`).join('')}`;

  const children = Array.from(el.childNodes);
  const elementChildren = children.filter((node) => node.nodeType === 1);
  const text = children
    .filter((node) => node.nodeType === 3 || node.nodeType === 4)
    .map((node) => node.data)
    .join('');

  if (elementChildren.length === 0) {
    if (isBlank(text)) return `${pad}${open}/>`;
    return `${pad}${open}>${escapeText(text.trim())}</${el.nodeName}>`;
  }
  const inner = elementChildren.map((child) => serializeElement(child, depth + 1));
  return [`${pad}${open}>`, ...inner, `${pad}</${el.nodeName}>`].join('\n');
}

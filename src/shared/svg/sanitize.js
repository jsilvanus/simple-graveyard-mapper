import { SvgError } from './errors.js';
import {
  ALLOWED_ATTRIBUTES,
  ALLOWED_ELEMENTS,
  DATA_ATTRIBUTES,
  SVG_NAMESPACE,
  TEXT_ELEMENTS,
} from './schema.js';
import { attributeNames, isBlank } from './xml.js';

const ELEMENTS = new Set(ALLOWED_ELEMENTS);
const ATTRIBUTES = new Set([...ALLOWED_ATTRIBUTES, ...DATA_ATTRIBUTES]);
const TEXT = new Set(TEXT_ELEMENTS);

/**
 * Enforces the allowlist of section 3.
 *
 * - `strict` (saves and publishes): any disallowed element, attribute, text or
 *   comment throws an SvgError whose `violations` lists all of them.
 * - `import` (legacy files): the disallowed items are removed and reported.
 *
 * The document is changed in place. A root that is not `<svg>` always throws.
 *
 * @param {any} doc
 * @param {{ mode?: 'strict' | 'import' }} [options]
 * @returns {{ doc: any, removed: Array<{ kind: string, name: string, element?: string, reason: string }> }}
 */
export function sanitize(doc, { mode = 'strict' } = {}) {
  if (mode !== 'strict' && mode !== 'import') {
    throw new TypeError(`unknown sanitize mode: ${mode}`);
  }
  const root = doc.documentElement;
  if (!root || root.nodeName !== 'svg') {
    throw new SvgError('root element must be <svg>', { code: 'root' });
  }
  const strip = mode === 'import';
  const found = [];

  // The root must declare the SVG namespace; import mode sets it when missing or wrong.
  if (!root.hasAttribute('xmlns') || root.getAttribute('xmlns') !== SVG_NAMESPACE) {
    found.push({
      kind: 'attribute',
      name: 'xmlns',
      element: 'svg',
      reason: `root xmlns must be ${SVG_NAMESPACE}`,
    });
    if (strip) root.setAttribute('xmlns', SVG_NAMESPACE);
  }

  const visit = (el) => {
    for (const name of attributeNames(el)) {
      // xmlns is allowed on the root only, and there it is checked above.
      if (name === 'xmlns' && el !== root) {
        found.push({ kind: 'attribute', name, element: el.nodeName, reason: 'not allowed here' });
        if (strip) el.removeAttribute(name);
        continue;
      }
      if (ATTRIBUTES.has(name)) continue;
      found.push({ kind: 'attribute', name, element: el.nodeName, reason: 'not allowed' });
      if (strip) el.removeAttribute(name);
    }
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 1) {
        if (!ELEMENTS.has(child.nodeName)) {
          found.push({
            kind: 'element',
            name: child.nodeName,
            element: el.nodeName,
            reason: 'not allowed',
          });
          if (strip) el.removeChild(child);
          continue;
        }
        visit(child);
      } else if (child.nodeType === 3 || child.nodeType === 4) {
        if (!isBlank(child.data) && !TEXT.has(el.nodeName)) {
          found.push({ kind: 'text', name: el.nodeName, reason: 'text not allowed' });
          if (strip) el.removeChild(child);
        }
      } else {
        const kind = child.nodeType === 8 ? 'comment' : 'processing-instruction';
        found.push({ kind, name: child.nodeName, element: el.nodeName, reason: 'not allowed' });
        if (strip) el.removeChild(child);
      }
    }
  };

  visit(root);

  if (!strip && found.length > 0) {
    throw new SvgError(`disallowed content: ${found.length} issue(s)`, {
      code: 'disallowed',
      violations: found,
    });
  }
  return { doc, removed: found };
}

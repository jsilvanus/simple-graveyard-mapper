import { normalizeAttribute } from './parse.js';
import { attributeNames, walkElements } from './xml.js';

/**
 * Compares two documents by element `id`. Only elements with an `id` take
 * part. Values are compared after the same numeric normalisation `serialize`
 * uses, so a difference in rounding alone is not reported. Child structure
 * and text are not compared; moving an element without changing its
 * attributes is not a change.
 *
 * @param {any} docA
 * @param {any} docB
 * @returns {{
 *   added: Array<{ id: string, tag: string, attrs: Record<string, string> }>,
 *   removed: Array<{ id: string, tag: string, attrs: Record<string, string> }>,
 *   changed: Array<{ id: string, attrs: Record<string, { from: string | null, to: string | null }> }>,
 * }}
 */
export function diff(docA, docB) {
  const a = byId(docA);
  const b = byId(docB);
  const added = [];
  const removed = [];
  const changed = [];

  for (const [id, el] of b) {
    if (!a.has(id)) added.push(describe(id, el));
  }
  for (const [id, el] of a) {
    if (!b.has(id)) removed.push(describe(id, el));
  }
  for (const [id, elA] of a) {
    const elB = b.get(id);
    if (!elB) continue;
    const attrs = {};
    const names = new Set([...attributeNames(elA), ...attributeNames(elB)]);
    for (const name of names) {
      const from = valueOf(elA, name);
      const to = valueOf(elB, name);
      if (from !== to) attrs[name] = { from, to };
    }
    if (elA.nodeName !== elB.nodeName) attrs.tag = { from: elA.nodeName, to: elB.nodeName };
    if (Object.keys(attrs).length > 0) changed.push({ id, attrs });
  }

  const byIdOrder = (x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
  added.sort(byIdOrder);
  removed.sort(byIdOrder);
  changed.sort(byIdOrder);
  return { added, removed, changed };
}

function byId(doc) {
  const map = new Map();
  const root = doc.documentElement;
  for (const el of [root, ...walkElements(root)]) {
    const id = el.hasAttribute('id') ? el.getAttribute('id') : null;
    if (id !== null && !map.has(id)) map.set(id, el);
  }
  return map;
}

function valueOf(el, name) {
  if (!el.hasAttribute(name)) return null;
  return normalizeAttribute(name, el.getAttribute(name));
}

function describe(id, el) {
  const attrs = {};
  for (const name of attributeNames(el)) attrs[name] = valueOf(el, name);
  return { id, tag: el.nodeName, attrs };
}

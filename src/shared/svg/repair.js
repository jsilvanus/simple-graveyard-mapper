import { numberTokens } from './numbers.js';
import { attr, walkElements } from './xml.js';

const INDEX = /^(?:0|[1-9]\d*)$/;

/**
 * Repairs problems that the editor can create by itself, so that an existing
 * draft can be opened, re-saved and published without losing any drawn shape.
 *
 * - Rule 3: when two elements share an id, the first keeps it and each later
 *   one gets a fresh `<id>-<n>` id. Nothing is deleted.
 * - Rule 5: a row whose data-start / data-end / data-headstone-edge /
 *   data-entry-edge is out of range or equal is given valid edge indices.
 *
 * Mutates `doc` and returns what changed. Callers show these changes so the
 * person can see them.
 *
 * @param {any} doc
 * @returns {{ changes: { rule: number, id?: string, from?: string, message: string }[] }}
 */
export function repairDocument(doc) {
  const changes = [];
  const root = doc.documentElement;
  if (!root || root.nodeName !== 'svg') return { changes };
  const all = [root, ...walkElements(root)];

  // Rule 3: rename later duplicates.
  const taken = new Set(all.map((el) => attr(el, 'id')).filter((id) => id !== null));
  const seen = new Set();
  for (const el of all) {
    const id = attr(el, 'id');
    if (id === null) continue;
    if (!seen.has(id)) {
      seen.add(id);
      continue;
    }
    let n = 2;
    while (taken.has(`${id}-${n}`)) n += 1;
    const next = `${id}-${n}`;
    taken.add(next);
    seen.add(next);
    el.setAttribute('id', next);
    changes.push({
      rule: 3,
      from: id,
      id: next,
      message: `Duplicate id "${id}" renamed to "${next}"; the first shape keeps "${id}".`,
    });
  }

  // Rule 5: keep row edge indices inside the polygon and different from each other.
  for (const el of all) {
    const kind = attr(el, 'data-kind');
    if (kind !== 'line' && kind !== 'row') continue;
    const id = attr(el, 'id') ?? undefined;
    const n = Math.floor(numberTokens(attr(el, 'points')).length / 2);
    if (n < 3) continue;
    const start = index(attr(el, 'data-start'));
    const end = index(attr(el, 'data-end'));
    const validStart = start !== null && start < n ? start : 0;
    let validEnd = end !== null && end < n && end !== validStart ? end : null;
    if (validEnd === null) validEnd = (validStart + Math.floor(n / 2)) % n;
    if (validStart !== start || validEnd !== end) {
      el.setAttribute('data-start', String(validStart));
      el.setAttribute('data-end', String(validEnd));
      changes.push({
        rule: 5,
        id,
        message: 'Row start and end edges were out of range or equal; they were reset.',
      });
    }
    for (const name of ['data-headstone-edge', 'data-entry-edge']) {
      const value = index(attr(el, name));
      if (value !== null && value >= n) {
        el.setAttribute(name, String(name === 'data-entry-edge' ? validStart : validEnd));
        changes.push({ rule: 5, id, message: `${name} was out of range and was reset.` });
      }
    }
  }
  return { changes };
}

function index(value) {
  if (value === null || !INDEX.test(value)) return null;
  return Number(value);
}

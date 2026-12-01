/**
 * A small least-recently-used cache. Entries are kept in insertion order; a
 * read moves an entry to the end, and the oldest entry is dropped when the
 * cache is full. In memory and per process.
 *
 * @param {{ max?: number }} [options] maximum number of entries (at least 1)
 */
export function createLruCache({ max = 64 } = {}) {
  if (!Number.isInteger(max) || max < 1)
    throw new RangeError('max must be an integer of at least 1');
  /** @type {Map<string, unknown>} */
  const entries = new Map();

  return {
    /** @returns {unknown | undefined} */
    get(key) {
      if (!entries.has(key)) return undefined;
      const value = entries.get(key);
      entries.delete(key);
      entries.set(key, value);
      return value;
    },
    set(key, value) {
      if (entries.has(key)) entries.delete(key);
      entries.set(key, value);
      if (entries.size > max) entries.delete(entries.keys().next().value);
    },
    /** Removes every entry whose key satisfies the predicate. */
    deleteWhere(predicate) {
      for (const key of [...entries.keys()]) {
        if (predicate(key)) entries.delete(key);
      }
    },
    clear() {
      entries.clear();
    },
    get size() {
      return entries.size;
    },
  };
}

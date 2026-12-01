/**
 * Adapter registry. The importer only reaches an adapter through this map and
 * only ever sees normalised rows.
 */
import hautaPrime from './hauta-prime.js';

/** @type {Map<string, typeof hautaPrime>} */
export const adapters = new Map([[hautaPrime.name, hautaPrime]]);

/** @param {string} name @returns {typeof hautaPrime | undefined} */
export function findAdapter(name) {
  return adapters.get(name);
}

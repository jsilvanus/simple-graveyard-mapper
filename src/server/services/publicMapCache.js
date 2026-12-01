import { createLruCache } from './lruCache.js';

/**
 * Serialised public map bodies, keyed by graveyard, published version and the
 * query shape (layers and background). A new publish gets a new version number,
 * so its key is new; publish and rollback also drop the graveyard's entries so
 * old bodies do not stay in memory.
 */
export const publicMapCache = createLruCache({ max: 128 });

/**
 * @param {string} graveyardId
 * @returns {string} the key prefix shared by every entry of one graveyard
 */
export function graveyardCachePrefix(graveyardId) {
  return `${graveyardId}|`;
}

/**
 * Drops every cached public map body for one graveyard.
 * @param {string} graveyardId
 */
export function invalidateGraveyardMaps(graveyardId) {
  const prefix = graveyardCachePrefix(graveyardId);
  publicMapCache.deleteWhere((key) => key.startsWith(prefix));
}

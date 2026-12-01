import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLruCache } from '../../../src/server/services/lruCache.js';
import {
  graveyardCachePrefix,
  invalidateGraveyardMaps,
  assetReferenceCache,
  publicMapCache,
} from '../../../src/server/services/publicMapCache.js';

describe('LRU cache', () => {
  it('keeps at most max entries and drops the least recently used', () => {
    const cache = createLruCache({ max: 2 });
    cache.set('a', 1);
    cache.set('b', 2);
    assert.equal(cache.get('a'), 1); // a is now the most recent
    cache.set('c', 3); // drops b
    assert.equal(cache.get('b'), undefined);
    assert.equal(cache.get('a'), 1);
    assert.equal(cache.get('c'), 3);
    assert.equal(cache.size, 2);
  });

  it('overwriting a key does not grow the cache', () => {
    const cache = createLruCache({ max: 2 });
    cache.set('a', 1);
    cache.set('a', 2);
    cache.set('b', 3);
    assert.equal(cache.get('a'), 2);
    assert.equal(cache.size, 2);
  });

  it('deleteWhere removes only the matching keys', () => {
    const cache = createLruCache({ max: 10 });
    cache.set('x|1', 'one');
    cache.set('x|2', 'two');
    cache.set('y|1', 'other');
    cache.deleteWhere((key) => key.startsWith('x|'));
    assert.equal(cache.size, 1);
    assert.equal(cache.get('y|1'), 'other');
  });

  it('rejects a bound below one', () => {
    assert.throws(() => createLruCache({ max: 0 }), RangeError);
  });
});

describe('public map cache', () => {
  it('invalidation drops one graveyard and leaves the others', () => {
    publicMapCache.clear();
    const a = '11111111-1111-4111-8111-111111111111';
    const b = '22222222-2222-4222-8222-222222222222';
    publicMapCache.set(`${graveyardCachePrefix(a)}1||false`, 'svg-a1');
    publicMapCache.set(`${graveyardCachePrefix(a)}2||false`, 'svg-a2');
    publicMapCache.set(`${graveyardCachePrefix(b)}1||false`, 'svg-b1');
    invalidateGraveyardMaps(a);
    assert.equal(publicMapCache.get(`${graveyardCachePrefix(a)}2||false`), undefined);
    assert.equal(publicMapCache.get(`${graveyardCachePrefix(b)}1||false`), 'svg-b1');
    publicMapCache.clear();
  });
});

describe('asset reference cache', () => {
  it('invalidation drops one graveyard entries and leaves the others', () => {
    assetReferenceCache.clear();
    const a = '11111111-1111-4111-8111-111111111111';
    const b = '22222222-2222-4222-8222-222222222222';
    assetReferenceCache.set(`${graveyardCachePrefix(a)}1`, new Set(['x']));
    assetReferenceCache.set(`${graveyardCachePrefix(b)}1`, new Set(['y']));
    invalidateGraveyardMaps(a);
    assert.equal(assetReferenceCache.get(`${graveyardCachePrefix(a)}1`), undefined);
    assert.deepEqual([...assetReferenceCache.get(`${graveyardCachePrefix(b)}1`)], ['y']);
    assetReferenceCache.clear();
  });
});

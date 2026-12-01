import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HttpError } from '../../../src/server/middleware/errors.js';
import {
  etagMatches,
  mapEtag,
  parseBackgroundParam,
  parseLayersParam,
} from '../../../src/server/services/publicMaps.js';

describe('parseLayersParam', () => {
  it('is undefined when absent, [] when empty, and trims and de-duplicates names', () => {
    assert.equal(parseLayersParam(undefined), undefined);
    assert.deepEqual(parseLayersParam(''), []);
    assert.deepEqual(parseLayersParam(' lines , sections,lines '), ['lines', 'sections']);
  });

  it('refuses unknown layers and repeated parameters with 400', () => {
    assert.throws(
      () => parseLayersParam('lines,nope'),
      (err) => err instanceof HttpError && err.status === 400,
    );
    assert.throws(
      () => parseLayersParam(['lines', 'sections']),
      (err) => err.status === 400,
    );
  });
});

describe('parseBackgroundParam', () => {
  it('accepts absent, 0 and 1 only', () => {
    assert.equal(parseBackgroundParam(undefined), false);
    assert.equal(parseBackgroundParam('0'), false);
    assert.equal(parseBackgroundParam('1'), true);
    assert.throws(
      () => parseBackgroundParam('true'),
      (err) => err.status === 400,
    );
  });
});

describe('mapEtag', () => {
  it('is stable for the same version and query', () => {
    assert.equal(
      mapEtag(3, { layers: 'lines', background: false }),
      mapEtag(3, { layers: 'lines', background: false }),
    );
  });

  it('changes with the version and with the query shape', () => {
    const base = mapEtag(3, { layers: 'lines', background: false });
    assert.match(base, /^"3-[0-9a-f]{16}"$/);
    assert.notEqual(base, mapEtag(4, { layers: 'lines', background: false }));
    assert.notEqual(base, mapEtag(3, { layers: 'sections', background: false }));
    assert.notEqual(base, mapEtag(3, { layers: 'lines', background: true }));
  });
});

describe('etagMatches', () => {
  const etag = '"2-abcdef0123456789"';
  it('matches the exact value, a weak copy, a list containing it, and *', () => {
    assert.equal(etagMatches(etag, etag), true);
    assert.equal(etagMatches(`W/${etag}`, etag), true);
    assert.equal(etagMatches(`"1-0000000000000000", ${etag}`, etag), true);
    assert.equal(etagMatches('*', etag), true);
  });

  it('does not match other values or a missing header', () => {
    assert.equal(etagMatches('"1-0000000000000000"', etag), false);
    assert.equal(etagMatches(undefined, etag), false);
  });
});

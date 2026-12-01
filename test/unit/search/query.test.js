import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HttpError } from '../../../src/server/middleware/errors.js';
import {
  decodeSearchCursor,
  encodeSearchCursor,
  parseDateFilter,
  parseSearchQuery,
  queryWords,
} from '../../../src/server/search/query.js';

const UUID = '3f2b8c1e-9a4d-4e7b-8c2a-1d2e3f4a5b6c';

function status(fn) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof HttpError, 'expected an HttpError');
    return err.status;
  }
  return 200;
}

describe('search query parsing', () => {
  it('requires a name of at least 3 characters after trimming', () => {
    assert.equal(
      status(() => parseSearchQuery({})),
      400,
    );
    assert.equal(
      status(() => parseSearchQuery({ name: 'ab' })),
      400,
    );
    assert.equal(
      status(() => parseSearchQuery({ name: '  ab  ' })),
      400,
    );
    assert.equal(parseSearchQuery({ name: '  Anna ' }).name, 'Anna');
  });

  it('rejects a name that is not a string, too long, or without letters or digits', () => {
    assert.equal(
      status(() => parseSearchQuery({ name: ['Anna', 'Maija'] })),
      400,
    );
    assert.equal(
      status(() => parseSearchQuery({ name: 'a'.repeat(101) })),
      400,
    );
    assert.equal(
      status(() => parseSearchQuery({ name: '...  --' })),
      400,
    );
  });

  it('splits words on anything that is not a letter or digit, lowercased', () => {
    assert.deepEqual(queryWords('Matti-Antero Ö'), ['matti', 'antero', 'ö']);
  });

  it('accepts an absent birth or death, a year, or a full date', () => {
    assert.equal(parseDateFilter(undefined, 'birth'), null);
    assert.equal(parseDateFilter('', 'birth'), null);
    assert.deepEqual(parseDateFilter('1931', 'birth'), { kind: 'year', year: 1931 });
    assert.deepEqual(parseDateFilter('1931-04-12', 'death'), { kind: 'date', date: '1931-04-12' });
  });

  it('rejects other shapes of date, including impossible dates', () => {
    for (const bad of ['31', '0000', '1931-4-12', '1931-02-30', '12.4.1931', 1931, ['1931']]) {
      assert.equal(
        status(() => parseDateFilter(bad, 'birth')),
        400,
        String(bad),
      );
    }
  });

  it('round-trips the cursor and rejects a broken one', () => {
    const cursor = { n: 'anna', c: 'A.1.1', i: UUID };
    assert.deepEqual(decodeSearchCursor(encodeSearchCursor(cursor)), cursor);
    assert.equal(decodeSearchCursor(undefined), null);
    assert.equal(
      status(() => decodeSearchCursor('not-a-cursor')),
      400,
    );
    const bad = Buffer.from(JSON.stringify({ n: 'x', c: 'A.1.1', i: 'nope' })).toString(
      'base64url',
    );
    assert.equal(
      status(() => decodeSearchCursor(bad)),
      400,
    );
  });
});

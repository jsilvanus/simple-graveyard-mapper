import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeCursor, encodeCursor } from '../../../src/server/graves/service.js';

describe('grave list cursor', () => {
  it('round-trips a (grave_code, id) position', () => {
    const last = { grave_code: 'II.12.7.a', id: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed' };
    assert.deepEqual(decodeCursor(encodeCursor(last)), last);
  });

  it('treats a missing cursor as the first page', () => {
    assert.equal(decodeCursor(undefined), null);
    assert.equal(decodeCursor(''), null);
  });

  it('refuses a cursor that is not what the server issued', () => {
    for (const value of ['abc', Buffer.from('{"x":1}').toString('base64url')]) {
      assert.throws(() => decodeCursor(value), { status: 400 });
    }
  });
});

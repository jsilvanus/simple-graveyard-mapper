import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scrubPayload, scrubValue, MAX_PAYLOAD_BYTES } from '../../../src/server/audit/scrub.js';

describe('audit scrubber', () => {
  it('drops contact keys at the top level', () => {
    assert.deepEqual(
      scrubValue({ contact_email: 'a@example.org', contact_phone: '1', name: 'x' }),
      { name: 'x' },
    );
  });

  it('drops the plain email and phone keys too', () => {
    assert.deepEqual(scrubValue({ email: 'a', phone: 'b', rights: ['view'] }), {
      rights: ['view'],
    });
  });

  it('matches keys case-insensitively', () => {
    assert.deepEqual(scrubValue({ Contact_Email: 'a', Phone: 'b', ok: 1 }), { ok: 1 });
  });

  it('drops keys at any depth, including inside arrays', () => {
    const input = {
      before: { request: { contact_email: 'a@example.org', reason: 'r' } },
      after: [{ phone: '123', grave: 'A-1-2' }, { ok: true }],
    };
    assert.deepEqual(scrubValue(input), {
      before: { request: { reason: 'r' } },
      after: [{ grave: 'A-1-2' }, { ok: true }],
    });
  });

  it('does not change the input object', () => {
    const input = { email: 'a' };
    scrubValue(input);
    assert.deepEqual(input, { email: 'a' });
  });

  it('returns null for an empty payload', () => {
    assert.equal(scrubPayload(undefined), null);
    assert.equal(scrubPayload(null), null);
  });

  it('replaces an oversized payload with a truncation marker', () => {
    const big = { note: 'x'.repeat(MAX_PAYLOAD_BYTES + 10) };
    const result = scrubPayload(big);
    assert.equal(result.truncated, true);
    assert.ok(result.bytes > MAX_PAYLOAD_BYTES);
  });

  it('keeps a payload at the size limit', () => {
    const small = { note: 'short' };
    assert.deepEqual(scrubPayload(small), small);
  });
});

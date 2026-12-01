import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DAY_MS, retentionCutoff } from '../../../src/server/jobs/retention.js';

describe('contact retention cutoff', () => {
  it('is the instant that many days before now', () => {
    const now = new Date('2027-01-31T12:00:00Z');
    assert.equal(retentionCutoff(now, 30).toISOString(), '2027-01-01T12:00:00.000Z');
    assert.equal(retentionCutoff(now, 1).getTime(), now.getTime() - DAY_MS);
  });
});

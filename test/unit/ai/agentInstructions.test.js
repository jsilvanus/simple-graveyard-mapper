import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { agentInstructions } from '../../../src/server/ai/agentInstructions.js';
import { SHARED_RULES, SYSTEM } from '../../../src/server/ai/prompt.js';

const KEY = `sgm_${'A'.repeat(43)}`;
const RUN_ID = '0b6e6f5a-1c2d-4e3f-8a9b-0c1d2e3f4a5b';
const text = agentInstructions({
  baseUrl: 'https://sigma.example/',
  tenant: 'parish',
  graveyard: 'north',
  runId: RUN_ID,
  key: KEY,
  expiresAt: new Date('2027-01-02T03:04:05.000Z'),
});

describe('the API prompt', () => {
  it('is byte-identical to the one before the split (PROMPT_VERSION 1 unchanged)', () => {
    const digest = createHash('sha256').update(SYSTEM).digest('hex');
    assert.equal(digest, 'c12b8203385ac9733a5a1f0fcd29018606371a97dbe25e97313a9c7706834f33');
  });

  it('contains the shared rules verbatim', () => {
    assert.ok(SYSTEM.includes(SHARED_RULES));
  });
});

describe('agent instructions', () => {
  it('has the run address once, without a doubled slash, and the key once', () => {
    assert.ok(text.includes(`https://sigma.example/api/agent/t/parish/g/north/runs/${RUN_ID}`));
    assert.ok(!text.includes('//api/agent'));
    assert.equal(text.split(KEY).length - 1, 1, 'the key appears once, in the setup block');
  });

  it('names the expiry in ISO time', () => {
    assert.ok(text.includes('2027-01-02T03:04:05.000Z'));
  });

  it('sends the key only as a bearer header and shows the four calls', () => {
    assert.ok(text.includes('Authorization: Bearer $KEY'));
    assert.ok(text.includes('-o crop-N.png'));
    assert.ok(text.includes('--data-binary @crop-N.json'));
    assert.ok(text.includes('$RUN/crops/N/known'));
    assert.ok(text.includes('"$RUN"'));
  });

  it('carries the shared crop rules and a full example answer', () => {
    assert.ok(text.includes(SHARED_RULES));
    assert.ok(text.includes('"cut_off": false'));
    assert.ok(text.includes('"rows": []'));
  });

  it('tells the agent what to do on 401 and to delete its images, and not to keep the key', () => {
    assert.ok(text.includes('401'));
    assert.ok(text.includes('delete the images'));
    assert.ok(text.includes('Do not write the key into any file'));
  });

  it('gives no name from a plan, and stays in English', () => {
    assert.ok(/Never copy a person's name/.test(text));
    assert.ok(!/[äöå]/i.test(text));
  });
});

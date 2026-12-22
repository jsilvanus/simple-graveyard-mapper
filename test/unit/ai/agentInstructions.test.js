import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { agentInstructions } from '../../../src/server/ai/agentInstructions.js';
import { SHARED_RULES, SYSTEM } from '../../../src/server/ai/prompt.js';

const DIGEST_V2 = '5f26f2bff3d34e59bba43d8c96a6d989abc88334fa076886882eba506db4ba9d';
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
  it('is the shared rules, unchanged by the split (PROMPT_VERSION 2 digest)', () => {
    const digest = createHash('sha256').update(SYSTEM).digest('hex');
    assert.equal(digest, DIGEST_V2);
  });

  it('contains the shared rules verbatim', () => {
    assert.ok(SYSTEM.includes(SHARED_RULES));
  });
});

describe('agent instructions', () => {
  it('has the run address without a doubled slash, and the key once', () => {
    assert.ok(text.includes(`https://sigma.example/api/agent/t/parish/g/north/runs/${RUN_ID}`));
    assert.ok(!text.includes('//api/agent'));
    assert.equal(text.split(KEY).length - 1, 1, 'the key appears once, in the setup command');
  });

  it('names the expiry in ISO time', () => {
    assert.ok(text.includes('2027-01-02T03:04:05.000Z'));
  });

  it('keeps the key in a header file and sends the four calls with the full address', () => {
    const run = `https://sigma.example/api/agent/t/parish/g/north/runs/${RUN_ID}`;
    assert.ok(text.includes(`'Authorization: Bearer ${KEY}' > auth.txt`));
    assert.ok(text.includes('-H @auth.txt'));
    assert.ok(text.includes(`cd sigma-crops && curl -s -H @auth.txt "${run}"`));
    assert.ok(text.includes(`"${run}/crops/N"`));
    assert.ok(text.includes(`"${run}/crops/N/known"`));
    assert.ok(text.includes('--data-binary @crop-N.json'));
    assert.ok(!text.includes('$KEY') && !text.includes('$RUN'), 'no shell variables');
  });

  it('uses relative paths only, and never a cd between commands', () => {
    assert.ok(!/(^|\s)\/(tmp|home|root)\//m.test(text));
    assert.ok(/command below starts with `cd sigma-crops &&`/.test(text));
  });

  it('tells the agent that a 204 goes back to the run status for the next crop', () => {
    assert.ok(/204[^\n]*\n[^\n]*call 1/.test(text));
    assert.ok(!text.includes('empty answer'));
  });

  it('tells the agent to skip known rows at the same place whatever the count', () => {
    assert.ok(/same place[\s\S]*count differs/.test(text));
  });

  it('carries the agent-only advice after the shared rules', () => {
    const shared = text.indexOf(SHARED_RULES);
    const advice = text.indexOf('## Rules for this job');
    assert.ok(shared > 0 && advice > shared);
    assert.ok(text.includes('One strip of cells is one row'));
    assert.ok(text.includes('zoom in'));
  });

  it('tells the agent about corners, outlines, the drop reasons and the drawing check', () => {
    assert.ok(text.includes('"corners"'));
    assert.ok(text.includes('outline'));
    assert.ok(
      text.includes('outside_image') && text.includes('not_convex') && text.includes('too_thin'),
    );
    assert.ok(text.includes('draw the four corners'));
    assert.ok(!text.includes('"box"'));
    assert.ok(!text.includes('angle_deg'));
  });

  it('carries the shared crop rules and a full example answer', () => {
    assert.ok(text.includes(SHARED_RULES));
    assert.ok(text.includes('"cut_off": false'));
    assert.ok(text.includes('"rows": []'));
  });

  it('tells the agent what to do on 401 and to delete the scratch folder at the end', () => {
    assert.ok(text.includes('401'));
    assert.ok(text.includes('delete the whole `sigma-crops` folder'));
    assert.ok(text.includes('Never commit the folder'));
  });

  it('gives no name from a plan, and stays in English', () => {
    assert.ok(/Never copy a person's name/.test(text));
    assert.ok(!/[äöå]/i.test(text));
  });
});

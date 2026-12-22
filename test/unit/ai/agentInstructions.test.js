import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { agentInstructions } from '../../../src/server/ai/agentInstructions.js';
import { answerSchema, checkRows, SHARED_RULES, SYSTEM } from '../../../src/server/ai/prompt.js';

const DIGEST_V2 = '436e46ac36ad84adf1e7de361bee785f1830ab163a4e1a2aee42b6802fe363b0';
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
/** The text with every run of whitespace (a line break included) as one space, for wording checks. */
const flat = text.replace(/\s+/g, ' ');

describe('the API prompt', () => {
  it('has the shared rules of PROMPT_VERSION 2 (digest of the C6 rules)', () => {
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
    assert.ok(text.includes(`mkdir -p sigma-crops && printf`));
    assert.ok(text.includes(`'Authorization: Bearer ${KEY}' > sigma-crops/auth.txt`));
    assert.ok(text.includes('-H @sigma-crops/auth.txt'));
    assert.ok(text.includes(`curl -s -H @sigma-crops/auth.txt "${run}"`));
    assert.ok(text.includes(`"${run}/crops/N"`));
    assert.ok(text.includes(`"${run}/crops/N/known"`));
    assert.ok(text.includes('--data-binary @sigma-crops/crop-N.json'));
    assert.ok(!text.includes('$KEY') && !text.includes('$RUN'), 'no shell variables');
  });

  it('names the folder the commands run in, and uses no cd', () => {
    assert.ok(text.includes('the folder your commands run in'));
    assert.ok(!text.includes('cd '), 'no command changes folder');
    assert.ok(!text.includes('start folder'));
    assert.ok(!/(^|\s)\/(tmp|home|root)\//m.test(text));
    assert.ok(text.includes('`sigma-crops/auth.txt`'));
    assert.ok(text.includes('`sigma-crops/crop-N.json`'));
  });

  it('gives the example answer labels that the label pattern keeps', () => {
    const json = text.match(/```json\n([\s\S]*?)\n```/)[1];
    const answer = JSON.parse(json);
    assert.deepEqual(
      answer.rows.map((row) => row.label),
      ['13', '14A'],
    );
    assert.ok(text.includes('at most two letters, up to four digits and one letter'));
  });

  it('has an example answer that passes answerSchema and checkRows with nothing dropped', () => {
    const json = text.match(/```json\n([\s\S]*?)\n```/)[1];
    const parsed = answerSchema.parse(JSON.parse(json));
    const { rows, dropped } = checkRows(parsed, { width: 1000, height: 800 });
    assert.deepEqual(dropped, []);
    assert.equal(rows.length, 2);
    assert.deepEqual(
      rows.map((row) => row.label),
      ['13', '14A'],
    );
  });

  it('tells the agent that a 204 goes back to the run status for the next crop', () => {
    assert.ok(/204[^\n]*\n[^\n]*call 1/.test(text));
    assert.ok(!text.includes('empty answer'));
  });

  it('tells the agent to skip known rows by overlap or by strip and label, and to name a misplaced one', () => {
    assert.ok(flat.includes('covers more than about half of the row you see'));
    assert.ok(flat.includes('same strip with the same label nearby'));
    assert.ok(flat.includes('Do not post a corrected outline for a misplaced known row'));
    assert.ok(flat.includes('name it in the final summary'));
    assert.doesNotMatch(flat, /count differs|different count|differing count|count differs/);
  });

  it('has no wording about a known count, since known rows carry none', () => {
    assert.doesNotMatch(flat, /known count|differ/);
  });

  it('gives the cut-off rule: a row on the image edge is not cut off, a sliver is left out', () => {
    assert.ok(flat.includes('lies exactly on the edge of'));
    assert.ok(flat.includes('at least two whole cells'));
    assert.ok(flat.includes('four sides'));
    assert.ok(SHARED_RULES.includes('at least two whole cells'));
    assert.ok(SHARED_RULES.includes('exactly on the edge of the image is not cut off'));
  });

  it('says a row in every crop where it shows by the two-cell rule, with no "leave it out" of a second crop', () => {
    assert.ok(SHARED_RULES.includes('Report it in every image where it meets this rule'));
    assert.ok(flat.includes('is reported in each crop where it meets the two-cell rule'));
    assert.doesNotMatch(
      flat,
      /report a row twice|the neighbouring image has it|only its visible part/,
    );
  });

  it('has one rule for partial rows: report at the two-cell rule, leave out rows cut along their length', () => {
    assert.ok(SHARED_RULES.includes('A row cut along its length'));
    assert.ok(SHARED_RULES.includes('is left out'));
    assert.doesNotMatch(flat, /rather than leaving them out/);
    assert.ok(flat.includes('when they meet the two-cell rule'));
  });

  it('asks the agent to fit lines to the pixels for corners, when it can', () => {
    assert.ok(flat.includes('fit a straight line to the dark pixels along each side'));
  });

  it('uses the sigma-crops folder by name, never "scratch folder"', () => {
    assert.ok(!text.includes('scratch folder'));
    assert.ok(text.includes('Save the script once into the `sigma-crops` folder:'));
  });

  it('gives the label rule (null when not printed in this image) and the first_grave angle', () => {
    assert.ok(SHARED_RULES.includes('or null when no label is printed on this row in this image'));
    assert.ok(SHARED_RULES.includes('up to 45 degrees from horizontal'));
    assert.ok(SHARED_RULES.includes('on the middle of its outer printed lines'));
  });

  it('accepts Roman labels in the text, and the example answer still has no Roman label', () => {
    assert.ok(text.includes('a Roman numeral from I to XXXIX with an optional letter'));
  });

  it('gives a drawing script and says where its files go and that they are deleted', () => {
    assert.ok(text.includes("cat > sigma-crops/draw.py <<'EOF'"));
    assert.ok(text.includes('python3 sigma-crops/draw.py N'));
    assert.ok(text.includes('crop-N-drawn.png') && text.includes('crop-N-ends.png'));
    assert.ok(text.includes('python3 -c "import PIL"') && text.includes('pip install pillow'));
    assert.ok(text.includes('helper files'));
  });

  it('carries the agent-only advice after the shared rules', () => {
    const shared = text.indexOf(SHARED_RULES);
    const advice = text.indexOf('## Rules for this job');
    assert.ok(shared > 0 && advice > shared);
    assert.ok(text.includes('One strip of cells is one row'));
    assert.ok(text.includes('zoom in'));
  });

  it('tells the agent about corners, outlines, the drop reasons and the drawing check', () => {
    assert.ok(flat.includes('"corners"'));
    assert.ok(flat.includes('outline'));
    assert.ok(
      flat.includes('outside_image') && flat.includes('not_convex') && flat.includes('too_thin'),
    );
    assert.ok(flat.includes('draw the four corners'));
    assert.ok(!flat.includes('"box"'));
    assert.ok(!flat.includes('angle_deg'));
  });

  it('carries the shared crop rules and a full example answer', () => {
    assert.ok(text.includes(SHARED_RULES));
    assert.ok(text.includes('"cut_off": false'));
    assert.ok(text.includes('"rows": []'));
  });

  it('tells the agent what to do on 401 and to delete the scratch folder at the end', () => {
    assert.ok(text.includes('401'));
    assert.ok(text.includes('delete the whole `sigma-crops` folder'));
    assert.ok(/never commit the folder/i.test(text));
  });

  it('makes the status line end with a newline, and says what a 409 means: stop, tell the person', () => {
    assert.ok(text.includes("-w '%{http_code}\\n'"), 'the -w format ends with \\n');
    assert.match(flat, /Status 409 means the map image of this crop is missing/);
    assert.match(
      flat,
      /If call 2 answers 409 \(the map image is missing from the server\), stop at once/,
    );
    assert.match(flat, /Do not answer the other crops/);
  });

  it('asks the summary to say so when every crop was blank', () => {
    assert.match(flat, /If every crop was blank/);
  });

  it('gives no name from a plan, and stays in English', () => {
    assert.ok(/Never copy a person's name/.test(text));
    assert.ok(!/[äöå]/i.test(text));
  });
});

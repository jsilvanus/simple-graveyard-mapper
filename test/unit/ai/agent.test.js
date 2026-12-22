import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGENT_KEY_PREFIX,
  bearerKey,
  hashAgentKey,
  keyMatches,
  knownRowSchema,
  knownRowsForCrop,
  newAgentKey,
  progressOf,
} from '../../../src/server/ai/agent.js';

describe('agent keys', () => {
  it('makes a prefixed key of 32 random bytes in base64url, different each time', () => {
    const a = newAgentKey();
    const b = newAgentKey();
    assert.match(a, /^sgm_[A-Za-z0-9_-]{43}$/);
    assert.notEqual(a, b);
    assert.ok(a.startsWith(AGENT_KEY_PREFIX));
  });

  it('stores only a SHA-256 hex digest, and matches the key only against it', () => {
    const key = newAgentKey();
    const hash = hashAgentKey(key);
    assert.match(hash, /^[0-9a-f]{64}$/);
    assert.ok(!hash.includes(key));
    assert.equal(keyMatches(key, hash), true);
    assert.equal(keyMatches(newAgentKey(), hash), false);
    assert.equal(keyMatches(key, null), false);
    assert.equal(keyMatches(undefined, hash), false);
  });

  it('reads only a bearer header with a key of the right shape', () => {
    const key = newAgentKey();
    assert.equal(bearerKey(`Bearer ${key}`), key);
    assert.equal(bearerKey(`bearer ${key}`), null);
    assert.equal(bearerKey(`Basic ${key}`), null);
    assert.equal(bearerKey(`Bearer ${key}x`), null);
    assert.equal(bearerKey(`Bearer sgm_short`), null);
    assert.equal(bearerKey(undefined), null);
  });
});

describe('known rows of a crop', () => {
  const crop = { x: 1000, y: 500, width: 400, height: 300 };

  it('keeps a row whose outline crosses the crop, unclipped, in crop pixels', () => {
    const outline = [
      [900, 520],
      [1100, 520],
      [1100, 560],
      [900, 560],
    ];
    const rows = knownRowsForCrop([{ section: 'II', label: '1', outline }], crop);
    assert.deepEqual(rows, [
      {
        section: 'II',
        label: '1',
        outline: [
          [-100, 20],
          [100, 20],
          [100, 60],
          [-100, 60],
        ],
      },
    ]);
  });

  it('shifts a row inside the crop to crop pixels', () => {
    const outline = [
      [1100, 600],
      [1200, 600],
      [1200, 650],
    ];
    const rows = knownRowsForCrop([{ section: null, label: null, outline }], crop);
    assert.deepEqual(rows, [
      {
        section: null,
        label: null,
        outline: [
          [100, 100],
          [200, 100],
          [200, 150],
        ],
      },
    ]);
  });

  it('lists a slanted row whose bounds are wider than its outline', () => {
    // A thin diagonal from the lower left to the upper right: its outline crosses the crop
    // corner region even though no vertex is inside it.
    const diagonal = [
      [1380, 480],
      [1420, 480],
      [1020, 800],
      [980, 800],
    ];
    assert.equal(
      knownRowsForCrop([{ section: null, label: null, outline: diagonal }], crop).length,
      1,
    );
  });

  it('lists a row that encloses the whole crop', () => {
    const big = [
      [0, 0],
      [3000, 0],
      [3000, 3000],
      [0, 3000],
    ];
    assert.equal(knownRowsForCrop([{ section: null, label: null, outline: big }], crop).length, 1);
  });

  it('leaves out a row outside the crop and one whose outline only touches its edge', () => {
    const rows = knownRowsForCrop(
      [
        {
          section: null,
          label: null,
          outline: [
            [0, 0],
            [100, 0],
            [100, 100],
          ],
        },
        {
          section: null,
          label: null,
          outline: [
            [1400, 500],
            [1500, 500],
            [1500, 600],
          ],
        },
        {
          section: null,
          label: null,
          outline: [
            [1100, 200],
            [1200, 200],
            [1200, 500],
          ],
        },
      ],
      crop,
    );
    assert.deepEqual(rows, []);
  });

  it('accepts the known row schema only with section, label and an outline of 3 to 24 points', () => {
    const ok = {
      section: 'II',
      label: '1',
      outline: [
        [0, 0],
        [10, 0],
        [10, 10],
      ],
    };
    assert.ok(knownRowSchema.safeParse(ok).success);
    assert.ok(knownRowSchema.safeParse({ ...ok, section: null, label: null }).success);
    assert.equal(knownRowSchema.safeParse({ ...ok, name: 'Someone' }).success, false);
    assert.equal(knownRowSchema.safeParse({ ...ok, label: 'x'.repeat(21) }).success, false);
    assert.equal(
      knownRowSchema.safeParse({
        ...ok,
        outline: [
          [0, 0],
          [1, 1],
        ],
      }).success,
      false,
    );
    assert.equal(
      knownRowSchema.safeParse({ ...ok, outline: Array.from({ length: 25 }, (_, i) => [i, i]) })
        .success,
      false,
    );
    assert.equal(knownRowSchema.safeParse({ ...ok, box: [0, 0, 10, 10] }).success, false);
  });
});

describe('progress of a run', () => {
  it('lists the crops in order, with the lowest unanswered one as next', () => {
    const progress = progressOf({
      crops: [
        { width: 10, height: 20 },
        { width: 30, height: 40 },
        { width: 50, height: 60 },
      ],
      crop_results: { 0: [], 2: [{}] },
    });
    assert.equal(progress.crops_total, 3);
    assert.equal(progress.crops_done, 2);
    assert.equal(progress.next, 1);
    assert.deepEqual(progress.crops[1], { n: 1, width: 30, height: 40, done: false });
    assert.equal(progress.crops[0].done, true);
  });

  it('has no next crop when every crop is answered', () => {
    const progress = progressOf({
      status: 'running',
      crops: [{ width: 1, height: 1 }],
      crop_results: { 0: [] },
    });
    assert.equal(progress.next, null);
    assert.equal(progress.crops_done, 1);
    assert.equal(progress.finished, false, 'finished is true only once the run is done');
  });

  it('says finished only for a done run', () => {
    const run = { crops: [{ width: 1, height: 1 }], crop_results: { 0: [] } };
    assert.equal(progressOf({ ...run, status: 'done' }).finished, true);
    assert.equal(progressOf({ ...run, status: 'stopped' }).finished, false);
  });
});

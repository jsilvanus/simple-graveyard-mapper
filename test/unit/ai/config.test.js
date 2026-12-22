import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConfigError, loadConfig } from '../../../src/server/config.js';
import { costOf, listedPrice, MODEL_PRICES } from '../../../src/server/ai/prices.js';

const BASE = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgres://sigma:secret@localhost:5432/sigma_dev',
};
const KEY = 'sk-ant-test-0123456789abcdef';

function problemsOf(env) {
  try {
    loadConfig({ ...BASE, ...env });
  } catch (err) {
    assert.ok(err instanceof ConfigError, `expected ConfigError, got ${err}`);
    return err.problems;
  }
  assert.fail('expected loadConfig to throw');
}

describe('config.ai defaults', () => {
  it('is off without a key, with the documented defaults', () => {
    const { ai } = loadConfig(BASE);
    assert.equal(ai.apiKey, undefined);
    assert.equal(ai.model, 'claude-opus-5-6');
    assert.equal(ai.effort, 'medium');
    assert.equal(ai.cropPx, 1400);
    assert.equal(ai.cropOverlapPx, 350);
    assert.equal(ai.maxRunUsd, 2);
    assert.equal(ai.monthlyUsd, 20);
    assert.deepEqual(ai.prices, { input: 4, output: 20 });
  });

  it('is frozen', () => {
    const { ai } = loadConfig(BASE);
    assert.ok(Object.isFrozen(ai));
    assert.ok(Object.isFrozen(ai.prices));
  });

  it('reads the key and the overrides from the environment', () => {
    const { ai } = loadConfig({
      ...BASE,
      ANTHROPIC_API_KEY: KEY,
      AI_MODEL: 'claude-haiku-5-5',
      AI_EFFORT: 'high',
      AI_CROP_PX: '1000',
      AI_CROP_OVERLAP_PX: '200',
      AI_MAX_RUN_USD: '0.5',
      AI_MONTHLY_USD: '12.25',
    });
    assert.equal(ai.apiKey, KEY);
    assert.equal(ai.model, 'claude-haiku-5-5');
    assert.equal(ai.effort, 'high');
    assert.equal(ai.cropPx, 1000);
    assert.equal(ai.cropOverlapPx, 200);
    assert.equal(ai.maxRunUsd, 0.5);
    assert.equal(ai.monthlyUsd, 12.25);
    assert.deepEqual(ai.prices, { input: 0.1, output: 0.5 });
  });
});

describe('config.ai validation', () => {
  it('rejects a crop size outside 600..1900 and a bad effort', () => {
    const problems = problemsOf({ AI_CROP_PX: '599', AI_EFFORT: 'extreme' });
    assert.ok(problems.some((p) => p.startsWith('AI_CROP_PX must be')));
    assert.ok(problems.some((p) => p.startsWith('AI_EFFORT must be one of')));
    assert.ok(problemsOf({ AI_CROP_PX: '1901' }).some((p) => p.startsWith('AI_CROP_PX')));
  });

  it('requires the overlap to be less than half the crop', () => {
    const problems = problemsOf({ AI_CROP_PX: '600', AI_CROP_OVERLAP_PX: '300' });
    assert.ok(problems.some((p) => p.includes('less than half')));
    assert.equal(problemsOf({ AI_CROP_OVERLAP_PX: '601' }).length, 1);
  });

  it('rejects zero, negative and non-decimal run limits', () => {
    for (const value of ['0', '-1', 'abc', '1001', '1e3']) {
      const problems = problemsOf({ AI_MAX_RUN_USD: value });
      assert.ok(
        problems.some((p) => p.startsWith('AI_MAX_RUN_USD')),
        value,
      );
    }
  });

  it('needs the two price overrides together', () => {
    const problems = problemsOf({ AI_PRICE_INPUT_USD: '3' });
    assert.ok(problems.some((p) => p.includes('must be set together')));
  });

  it('refuses an unlisted model with a key, unless both prices are given', () => {
    const problems = problemsOf({ ANTHROPIC_API_KEY: KEY, AI_MODEL: 'claude-future-9' });
    assert.ok(problems.some((p) => p.includes('not in the price table')));
    const { ai } = loadConfig({
      ...BASE,
      ANTHROPIC_API_KEY: KEY,
      AI_MODEL: 'claude-future-9',
      AI_PRICE_INPUT_USD: '3',
      AI_PRICE_OUTPUT_USD: '15',
    });
    assert.deepEqual(ai.prices, { input: 3, output: 15 });
  });

  it('allows an unlisted model without a key', () => {
    const { ai } = loadConfig({ ...BASE, AI_MODEL: 'claude-future-9' });
    assert.equal(ai.prices, null);
  });

  it('never echoes the key in a problem message', () => {
    const problems = problemsOf({
      ANTHROPIC_API_KEY: KEY,
      AI_MODEL: 'claude-future-9',
      AI_CROP_PX: '5',
    });
    assert.ok(problems.length >= 2);
    for (const problem of problems) assert.ok(!problem.includes(KEY));
  });
});

describe('model prices', () => {
  it('lists the four models of the pricing page', () => {
    assert.deepEqual(MODEL_PRICES['claude-sonnet-5-6'], { input: 2, output: 10 });
    assert.equal(listedPrice('claude-unknown'), null);
  });

  it('costs one request from its tokens', () => {
    const cost = costOf(
      { input: 4, output: 20 },
      { input_tokens: 500_000, output_tokens: 100_000 },
    );
    assert.equal(cost, 2 + 2);
  });
});

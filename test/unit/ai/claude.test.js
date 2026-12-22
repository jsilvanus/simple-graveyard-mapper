import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { APIError, AuthenticationError, BadRequestError, RateLimitError } from '@anthropic-ai/sdk';
import { AiReaderError, createClaudeReader } from '../../../src/server/ai/claude.js';
import { JSON_SCHEMA, SYSTEM } from '../../../src/server/ai/prompt.js';

const FAKE_KEY = 'sk-ant-fake-key-never-real-0000';
const PNG = Buffer.from('89504e47', 'hex');
const GOOD_ANSWER = JSON.stringify({
  rows: [
    {
      corners: [
        [100, 100],
        [400, 100],
        [400, 140],
        [100, 140],
      ],
      graves: 10,
      label: 'II 12',
      number_low: 1,
      number_high: 10,
      first_grave: 'left',
      certainty: 'high',
      cut_off: false,
    },
  ],
});

/** Fake of client.messages.create that answers with the given response or throws. */
function fakeClient(result) {
  const calls = [];
  return {
    calls,
    messages: {
      async create(params, options) {
        calls.push({ params, options });
        if (result instanceof Error) throw result;
        return result;
      },
    },
  };
}

const response = (overrides = {}) => ({
  stop_reason: 'end_turn',
  content: [{ type: 'text', text: GOOD_ANSWER }],
  usage: {
    input_tokens: 1000,
    output_tokens: 200,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  },
  ...overrides,
});

const readWith = (client, logger) =>
  createClaudeReader({
    apiKey: FAKE_KEY,
    model: 'claude-opus-5-6',
    effort: 'medium',
    client,
    logger,
  }).readRows({ png: PNG, width: 1000, height: 800, signal: undefined });

describe('claude reader: request', () => {
  it('sends the image, the prompt and the output format, and nothing the model rejects', async () => {
    const client = fakeClient(response());
    await readWith(client);
    const { params, options } = client.calls[0];
    assert.equal(params.model, 'claude-opus-5-6');
    assert.equal(params.max_tokens, 16000);
    assert.equal(params.system, SYSTEM);
    assert.deepEqual(params.output_config, {
      effort: 'medium',
      format: { type: 'json_schema', schema: JSON_SCHEMA },
    });
    const [image, text] = params.messages[0].content;
    assert.equal(image.type, 'image');
    assert.equal(image.source.media_type, 'image/png');
    assert.equal(image.source.data, PNG.toString('base64'));
    assert.deepEqual(image.transformations, { oversized_image: 'error' });
    assert.equal(text.type, 'text');
    for (const forbidden of ['thinking', 'temperature', 'tool_choice', 'top_p']) {
      assert.equal(Object.hasOwn(params, forbidden), false, forbidden);
    }
    assert.ok('signal' in options);
  });
});

describe('claude reader: answers', () => {
  it('returns the checked rows and the usage, counting cache tokens as input', async () => {
    const result = await readWith(
      fakeClient(
        response({
          usage: {
            input_tokens: 1000,
            output_tokens: 200,
            cache_creation_input_tokens: 50,
            cache_read_input_tokens: 25,
          },
        }),
      ),
    );
    assert.equal(result.problem, null);
    assert.equal(result.rows.length, 1);
    assert.deepEqual(result.usage, { input_tokens: 1075, output_tokens: 200 });
  });

  for (const [stopReason, problem] of [
    ['refusal', 'refusal'],
    ['max_tokens', 'truncated'],
    ['model_context_window_exceeded', 'truncated'],
    ['schema_enforcement_failed', 'bad_output'],
  ]) {
    it(`reports ${stopReason} as ${problem} and keeps the usage`, async () => {
      const result = await readWith(fakeClient(response({ stop_reason: stopReason, content: [] })));
      assert.equal(result.problem, problem);
      assert.deepEqual(result.rows, []);
      assert.equal(result.usage.input_tokens, 1000);
      assert.equal(result.usage.output_tokens, 200);
    });
  }

  it('reports an answer that is not the expected JSON as bad output', async () => {
    const result = await readWith(
      fakeClient(response({ content: [{ type: 'text', text: 'not json' }] })),
    );
    assert.equal(result.problem, 'bad_output');
    assert.equal(result.usage.output_tokens, 200);
  });

  it('reads text blocks only', async () => {
    const result = await readWith(
      fakeClient(
        response({
          content: [
            { type: 'thinking', thinking: 'x' },
            { type: 'text', text: GOOD_ANSWER },
          ],
        }),
      ),
    );
    assert.equal(result.rows.length, 1);
  });
});

describe('claude reader: errors', () => {
  const headers = () => new Headers({ 'request-id': 'req_test_1' });
  const cases = [
    [new AuthenticationError(401, undefined, 'bad', headers()), 'auth'],
    [new RateLimitError(429, undefined, 'slow', headers()), 'rate_limited'],
    [new BadRequestError(400, undefined, 'no', headers()), 'rejected'],
    [new APIError(503, undefined, 'down', headers()), 'unavailable'],
    [new Error('network'), 'unavailable'],
  ];
  for (const [err, code] of cases) {
    it(`maps ${err.constructor.name} to ${code}`, async () => {
      await assert.rejects(readWith(fakeClient(err)), (thrown) => {
        assert.ok(thrown instanceof AiReaderError);
        assert.equal(thrown.code, code);
        return true;
      });
    });
  }

  it('logs only the code, the status and the request id, never the key or the content', async () => {
    const logged = [];
    const logger = { warn: (fields, message) => logged.push({ fields, message }) };
    const err = new AuthenticationError(401, undefined, `bad key ${FAKE_KEY}`, headers());
    await assert.rejects(readWith(fakeClient(err), logger));
    assert.equal(logged.length, 1);
    assert.deepEqual(logged[0].fields, { code: 'auth', status: 401, requestId: 'req_test_1' });
    assert.ok(!JSON.stringify(logged).includes(FAKE_KEY));
  });
});

/**
 * The one place that calls the Anthropic API for AI mapping. Each call sends one
 * greyscale crop and the fixed prompt, and gets back the rows of that crop and
 * the tokens it used. Errors carry a short code; nothing else is logged.
 */
import Anthropic, {
  APIUserAbortError,
  AuthenticationError,
  BadRequestError,
  PermissionDeniedError,
  RateLimitError,
} from '@anthropic-ai/sdk';
import { answerSchema, checkRows, JSON_SCHEMA, SYSTEM, userText } from './prompt.js';

/** Upper limit of output tokens per crop. The highest cost per crop is priced from it. */
export const MAX_OUTPUT_TOKENS = 16_000;
/** Time allowed for one request, including the SDK's own retries. */
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;

/** Error with a short code the run can act on. */
export class AiReaderError extends Error {
  /**
   * @param {'auth' | 'rate_limited' | 'rejected' | 'unavailable' | 'cancelled'} code
   * @param {{ status?: number, requestId?: string | null }} [details]
   */
  constructor(code, { status, requestId } = {}) {
    super(`AI request failed: ${code}`);
    this.name = 'AiReaderError';
    this.code = code;
    this.status = status ?? null;
    this.requestId = requestId ?? null;
  }
}

/**
 * @param {unknown} err
 * @returns {'auth' | 'rate_limited' | 'rejected' | 'unavailable' | 'cancelled'}
 */
export function codeOf(err) {
  if (err instanceof AuthenticationError || err instanceof PermissionDeniedError) return 'auth';
  if (err instanceof RateLimitError) return 'rate_limited';
  if (err instanceof BadRequestError) return 'rejected';
  if (err instanceof APIUserAbortError) return 'cancelled';
  return 'unavailable';
}

/**
 * Input tokens of a response. Cache counters are included, so the cost is never
 * understated if caching is ever switched on.
 *
 * @param {{ input_tokens: number, output_tokens: number,
 *   cache_creation_input_tokens?: number | null, cache_read_input_tokens?: number | null }} usage
 */
function usageOf(usage) {
  return {
    input_tokens:
      (usage.input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0),
    output_tokens: usage.output_tokens ?? 0,
  };
}

/**
 * @param {string} stopReason
 * @returns {'refusal' | 'truncated' | 'bad_output' | null} null when the answer is usable
 */
function problemOf(stopReason) {
  if (stopReason === 'end_turn') return null;
  if (stopReason === 'refusal') return 'refusal';
  if (stopReason === 'max_tokens' || stopReason === 'model_context_window_exceeded') {
    return 'truncated';
  }
  return 'bad_output';
}

/**
 * @param {{
 *   apiKey: string,
 *   model: string,
 *   effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max',
 *   client?: { messages: { create: (params: object, options?: object) => Promise<any> } },
 *   logger?: { warn: (fields: object, message: string) => void },
 * }} options
 */
export function createClaudeReader({ apiKey, model, effort, client, logger }) {
  const api = client ?? new Anthropic({ apiKey, timeout: REQUEST_TIMEOUT_MS });

  return {
    /**
     * Reads the rows of one crop.
     *
     * @param {{ png: Buffer, width: number, height: number, signal?: AbortSignal }} input
     * @returns {Promise<{ rows: ReturnType<typeof checkRows>['rows'],
     *   usage: { input_tokens: number, output_tokens: number },
     *   problem: null | 'refusal' | 'truncated' | 'bad_output' }>}
     * @throws {AiReaderError} when the request itself failed; `code` says why
     */
    async readRows({ png, width, height, signal }) {
      let response;
      try {
        response = await api.messages.create(
          {
            model,
            max_tokens: MAX_OUTPUT_TOKENS,
            system: SYSTEM,
            output_config: {
              effort,
              format: { type: 'json_schema', schema: JSON_SCHEMA },
            },
            messages: [
              {
                role: 'user',
                content: [
                  {
                    type: 'image',
                    source: {
                      type: 'base64',
                      media_type: 'image/png',
                      data: png.toString('base64'),
                    },
                    transformations: { oversized_image: 'error' },
                  },
                  { type: 'text', text: userText({ width, height }) },
                ],
              },
            ],
          },
          { signal },
        );
      } catch (err) {
        const code = codeOf(err);
        const status = typeof err?.status === 'number' ? err.status : null;
        const requestId = typeof err?.requestID === 'string' ? err.requestID : null;
        logger?.warn({ code, status, requestId }, 'AI mapping request failed');
        throw new AiReaderError(code, { status, requestId });
      }

      const usage = usageOf(response.usage ?? {});
      const problem = problemOf(response.stop_reason);
      if (problem) return { rows: [], usage, problem };

      const text = (response.content ?? [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('');
      let parsed;
      try {
        parsed = answerSchema.safeParse(JSON.parse(text));
      } catch {
        return { rows: [], usage, problem: 'bad_output' };
      }
      if (!parsed.success) return { rows: [], usage, problem: 'bad_output' };
      const { rows } = checkRows(parsed.data, { width, height });
      return { rows, usage, problem: null };
    },
  };
}

/**
 * The reader the server uses when a key is configured; undefined without one.
 *
 * @param {{ ai: { apiKey?: string, model: string, effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' } }} config
 * @param {{ warn: (fields: object, message: string) => void }} [logger]
 */
export function readerFromConfig(config, logger) {
  if (!config.ai.apiKey) return undefined;
  return createClaudeReader({
    apiKey: config.ai.apiKey,
    model: config.ai.model,
    effort: config.ai.effort,
    logger,
  });
}

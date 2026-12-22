/**
 * Prices of the models the AI mapping tool may use, in USD per million tokens.
 * The table is read from the official pricing page on the date below. A model
 * that is not in the table needs AI_PRICE_INPUT_USD and AI_PRICE_OUTPUT_USD.
 */

export const PRICES_CHECKED_ON = '2026-12-22';
export const PRICES_SOURCE_URL = 'https://platform.claude.com/docs/en/about-claude/pricing';

/** @type {Readonly<Record<string, Readonly<{ input: number, output: number }>>>} */
export const MODEL_PRICES = Object.freeze({
  'claude-opus-5-6': Object.freeze({ input: 4, output: 20 }),
  'claude-opus-5-5': Object.freeze({ input: 4, output: 20 }),
  'claude-sonnet-5-6': Object.freeze({ input: 2, output: 10 }),
  'claude-haiku-5-5': Object.freeze({ input: 0.1, output: 0.5 }),
});

/**
 * @param {string} model
 * @returns {{ input: number, output: number } | null} the listed price, or null when unlisted
 */
export function listedPrice(model) {
  return Object.hasOwn(MODEL_PRICES, model) ? MODEL_PRICES[model] : null;
}

/**
 * Cost of one request in USD, from its token counts.
 *
 * @param {{ input: number, output: number }} prices USD per million tokens
 * @param {{ input_tokens: number, output_tokens: number }} usage
 * @returns {number} the cost, not rounded
 */
export function costOf(prices, usage) {
  return (usage.input_tokens * prices.input + usage.output_tokens * prices.output) / 1_000_000;
}

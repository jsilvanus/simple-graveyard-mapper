import { readFileSync } from 'node:fs';
import { parse } from '../../../src/shared/svg/index.js';

/**
 * Reads a synthetic fixture from test/fixtures/svg/.
 * @param {string} name
 * @returns {string}
 */
export function fixture(name) {
  return readFileSync(new URL(`../../fixtures/svg/${name}`, import.meta.url), 'utf8');
}

/**
 * Wraps layer content in a schema 1 document.
 * @param {string} body
 * @param {string} [attrs]
 * @returns {any}
 */
export function doc(body, attrs = 'data-sigma-schema="1"') {
  return parse(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" ${attrs}>${body}</svg>`,
  );
}

/** A minimal valid map: one section, one single line with a count, one grave. */
export const VALID_BODY = `
  <g data-layer="sections"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>
  <g data-layer="lines"><polygon id="l-A-1" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="0" data-end="2" data-grave-count="3" points="0,0 40,0 40,10 0,10"/></g>
  <g data-layer="graves"><circle id="g-A-1-1" data-kind="grave" data-section="A" data-line="1" data-grave="1" cx="1" cy="1" r="1"/></g>
`;

/**
 * @param {{ errors: Array<{ rule: unknown }>, warnings: unknown[] }} result
 * @param {number | string} rule
 * @returns {number} how many errors name that rule
 */
export function errorsFor(result, rule) {
  return result.errors.filter((e) => e.rule === rule).length;
}

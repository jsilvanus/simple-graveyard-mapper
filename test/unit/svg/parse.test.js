import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SVG_BYTES, SvgError, parse, serialize } from '../../../src/shared/svg/index.js';
import { fixture } from './helpers.js';

test('serialize(parse(x)) is stable: a second round trip gives the same text', () => {
  for (const name of ['valid-map.svg', 'unsafe-script.svg', 'legacy-three-sections.svg']) {
    const once = serialize(parse(fixture(name)));
    const twice = serialize(parse(once));
    assert.equal(twice, once, name);
  }
});

test('serialize sorts attributes and indents children', () => {
  const text = serialize(
    parse(
      '<svg xmlns="http://www.w3.org/2000/svg" data-sigma-schema="1"><g data-layer="sections"><polygon points="0,0 1,0 1,1" data-kind="section" id="s"/></g></svg>',
    ),
  );
  assert.match(text, /<polygon data-kind="section" id="s" points="0,0 1,0 1,1"\/>/);
  assert.match(text, /\n {2}<g /);
  assert.ok(text.endsWith('\n'));
});

test('numbers in points, d, cx, cy and r are rounded to 2 decimals', () => {
  const doc = parse(
    '<svg xmlns="http://www.w3.org/2000/svg"><polygon points="1.23456,2.5 -0.001,3"/><path d="M1.006 2.994 L3.14159 -0.004"/><circle cx="7.777" cy="1e1" r="0.126"/></svg>',
  );
  const text = serialize(doc);
  assert.match(text, /points="1.23,2.5 0,3"/);
  assert.match(text, /d="M1.01 2.99 L3.14 0"/); // 1.006 -> 1.01, 2.994 -> 2.99
  assert.match(text, /cx="7.78" cy="10" r="0.13"/);
});

test('parse refuses a DOCTYPE', () => {
  assert.throws(
    () => parse(fixture('doctype.svg')),
    (e) => e instanceof SvgError && e.code === 'doctype',
  );
});

test('parse refuses entity declarations', () => {
  assert.throws(
    () => parse(fixture('entity.svg')),
    (e) => e instanceof SvgError && e.code === 'doctype',
  );
});

test('parse refuses input over 5 MB', () => {
  const padding = 'x'.repeat(MAX_SVG_BYTES);
  assert.throws(
    () => parse(`<svg xmlns="http://www.w3.org/2000/svg"><title>${padding}</title></svg>`),
    (e) => e instanceof SvgError && e.code === 'too_large',
  );
});

test('parse refuses malformed XML and non-string input', () => {
  assert.throws(
    () => parse('<svg><g></svg>'),
    (e) => e.code === 'xml',
  );
  assert.throws(
    () => parse(42),
    (e) => e.code === 'input',
  );
});

/** An SVG whose nesting is `levels` deep, the root counting as level 1. */
function nested(levels) {
  const open = '<g>'.repeat(levels - 1);
  const close = '</g>'.repeat(levels - 1);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">${open}${close}</svg>`;
}

test('parse accepts nesting up to 32 levels', () => {
  assert.doesNotThrow(() => parse(nested(32)));
});

test('parse refuses nesting deeper than 32 levels with code too_deep', () => {
  assert.throws(
    () => parse(nested(33)),
    (e) => e instanceof SvgError && e.code === 'too_deep',
  );
});

test('parse refuses a very deep document without overflowing the stack', () => {
  assert.throws(
    () => parse(nested(5000)),
    (e) => e instanceof SvgError && e.code === 'too_deep',
  );
});

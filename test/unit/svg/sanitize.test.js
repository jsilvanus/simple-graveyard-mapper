import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SvgError, parse, sanitize, serialize } from '../../../src/shared/svg/index.js';
import { fixture } from './helpers.js';

test('strict mode throws on <script>, on* attributes, href, foreignObject and style', () => {
  const doc = parse(fixture('unsafe-script.svg'));
  assert.throws(
    () => sanitize(doc, { mode: 'strict' }),
    (e) => {
      assert.ok(e instanceof SvgError);
      assert.equal(e.code, 'disallowed');
      const names = e.violations.map((v) => v.name);
      // The disallowed <a> is reported as a whole and not descended into; its xlink:href is not listed separately.
      for (const expected of [
        'script',
        'onload',
        'layer',
        'a',
        'foreignObject',
        'href',
        'style',
        'xmlns:xlink',
      ]) {
        assert.ok(names.includes(expected), `missing violation for ${expected}`);
      }
      return true;
    },
  );
});

test('import mode removes the same content and reports it', () => {
  const doc = parse(fixture('unsafe-script.svg'));
  const { removed } = sanitize(doc, { mode: 'import' });
  const text = serialize(doc);
  assert.doesNotMatch(text, /script|onload|xlink|href|foreignObject|style|<a\b|div/);
  assert.ok(removed.some((r) => r.kind === 'element' && r.name === 'script'));
  assert.ok(removed.some((r) => r.kind === 'attribute' && r.name === 'onload'));
  assert.ok(removed.some((r) => r.kind === 'element' && r.name === 'a'));
  assert.ok(removed.some((r) => r.kind === 'attribute' && r.name === 'style'));
});

test('strict mode passes a clean document and returns no removals', () => {
  const doc = parse(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><title>ok</title><g><circle cx="1" cy="1" r="1"/></g></svg>',
  );
  const result = sanitize(doc, { mode: 'strict' });
  assert.deepEqual(result.removed, []);
  assert.equal(result.doc, doc);
});

test('text outside title and desc is refused', () => {
  assert.throws(
    () => sanitize(parse('<svg xmlns="http://www.w3.org/2000/svg"><g>hello</g></svg>')),
    (e) => e.violations.some((v) => v.kind === 'text'),
  );
});

test('a root that is not svg is refused in both modes', () => {
  const doc = parse('<html xmlns="http://www.w3.org/1999/xhtml"/>');
  assert.throws(
    () => sanitize(doc),
    (e) => e.code === 'root',
  );
  assert.throws(
    () => sanitize(doc, { mode: 'import' }),
    (e) => e.code === 'root',
  );
});

test('an unknown mode is a programming error', () => {
  assert.throws(
    () => sanitize(parse('<svg xmlns="http://www.w3.org/2000/svg"/>'), { mode: 'lenient' }),
    TypeError,
  );
});

test('unknown data-* attributes are refused', () => {
  assert.throws(
    () => sanitize(parse('<svg xmlns="http://www.w3.org/2000/svg"><g data-secret="1"/></svg>')),
    (e) => e.violations.some((v) => v.name === 'data-secret'),
  );
});

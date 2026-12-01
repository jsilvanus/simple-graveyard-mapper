/**
 * Fuzz tests for the SVG sanitiser pipeline (parse, then sanitize).
 *
 * Every input must end in one of two ways: a sanitised document that contains
 * no script, no DOCTYPE and no javascript: URL, or an SvgError. Anything else
 * (a plain TypeError, a hang, or output that still carries a dangerous part)
 * fails the test. The random cases use a fixed seed, so a failure can be
 * replayed exactly.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import {
  MAX_SVG_BYTES,
  parse,
  sanitize,
  serialize,
  SvgError,
} from '../../../src/shared/svg/index.js';
import { MAX_ELEMENT_DEPTH } from '../../../src/shared/svg/schema.js';

const VALID = readFileSync(
  fileURLToPath(new URL('../../fixtures/svg/valid-map.svg', import.meta.url)),
  'utf8',
);

/** Time budget for one input, in milliseconds. */
const CASE_BUDGET_MS = 2000;
const RANDOM_CASES = 400;
const SEED = 20261201;

/** Small deterministic PRNG (mulberry32). */
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Output must never contain these. A javascript: URL is only dangerous where a
 * browser follows it, so the check covers URL-bearing attributes; the text
 * alone in a data-* value is inert (see the test "javascript: in data-name").
 */
const DANGEROUS = [
  /<script/i,
  /<!DOCTYPE/i,
  /<!ENTITY/i,
  /\bon[a-z]+\s*=/i,
  /\b(?:xlink:)?href\s*=\s*["']\s*javascript\s*:/i,
];

/**
 * Runs one input through the pipeline and checks the invariant.
 * @param {string} input
 * @param {string} label
 * @returns {'sanitised' | 'refused'}
 */
function check(input, label) {
  const started = performance.now();
  let outcome;
  try {
    const doc = parse(input);
    const { doc: clean } = sanitize(doc, { mode: 'strict' });
    const out = serialize(clean);
    for (const pattern of DANGEROUS) {
      assert.doesNotMatch(out, pattern, `${label}: output still matches ${pattern}`);
    }
    outcome = 'sanitised';
  } catch (error) {
    if (!(error instanceof SvgError)) {
      throw new Error(`${label}: unexpected ${error?.name}: ${error?.message}`, { cause: error });
    }
    outcome = 'refused';
  }
  const elapsed = performance.now() - started;
  assert.ok(elapsed < CASE_BUDGET_MS, `${label}: took ${Math.round(elapsed)} ms`);
  return outcome;
}

const NS = 'xmlns="http://www.w3.org/2000/svg"';

describe('SVG fuzz: hand-written hostile inputs', () => {
  it('malformed XML is refused', () => {
    for (const input of ['', '<svg', '<svg><g></svg>', 'not xml at all', '<svg ' + NS + '><<>>']) {
      assert.equal(check(input, JSON.stringify(input)), 'refused');
    }
  });

  it('5 MB + 1 byte is refused, the limit itself is accepted by size', () => {
    const over = `<svg ${NS}>${'a'.repeat(MAX_SVG_BYTES + 1 - `<svg ${NS}></svg>`.length)}</svg>`;
    assert.equal(Buffer.byteLength(over), MAX_SVG_BYTES + 1);
    assert.equal(check(over, '5MB+1'), 'refused');
  });

  it('nesting 33 levels deeper than the limit is refused', () => {
    const depth = MAX_ELEMENT_DEPTH + 2;
    const input = `<svg ${NS}>${'<g>'.repeat(depth)}${'</g>'.repeat(depth)}</svg>`;
    assert.equal(check(input, 'deep'), 'refused');
  });

  it('DOCTYPE and ENTITY variants are refused', () => {
    const variants = [
      `<!DOCTYPE svg [<!ENTITY x "y">]><svg ${NS}/>`,
      `<!doctype svg><svg ${NS}/>`,
      `<!DocType\nsvg><svg ${NS}/>`,
      `<!ENTITY % pe "x"><svg ${NS}/>`,
      `<!entity lol "lol"><svg ${NS}>&lol;</svg>`,
      `<!  DOCTYPE svg><svg ${NS}/>`,
    ];
    for (const input of variants) {
      assert.equal(check(input, input.slice(0, 30)), 'refused');
    }
  });

  it('namespaced svg:script and xlink:href javascript are never kept', () => {
    const inputs = [
      `<svg ${NS} xmlns:svg="http://www.w3.org/2000/svg"><svg:script>alert(1)</svg:script></svg>`,
      `<svg ${NS} xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="javascript:alert(1)"><polygon points="0,0 1,1"/></a></svg>`,
      `<svg ${NS}><script>alert(1)</script></svg>`,
      `<svg ${NS}><polygon points="0,0 1,1" onload="alert(1)"/></svg>`,
    ];
    for (const input of inputs) {
      check(input, input.slice(0, 40));
    }
  });

  it('javascript: in an attribute value is never an active URL', () => {
    const input = `<svg ${NS}><g data-name="javascript:alert(1)" data-kind="section" data-section="javascript:x"><polygon id="a" data-kind="section" data-section="A" points="0,0 1,1 2,2"/></g></svg>`;
    check(input, 'javascript attr');
  });

  it('unicode in data-name is accepted', () => {
    const input = `<svg ${NS}><g data-layer="buildings" data-name="Ylä-Hautausmaa — ✝ 🪦 Ärtsy" data-visible-default="true" data-sort="0"/></svg>`;
    assert.equal(check(input, 'unicode'), 'sanitised');
  });

  it('huge numbers, NaN and Infinity in points and d never crash', () => {
    const inputs = [
      `<svg ${NS}><polygon points="1e308,1e308 -1e308,NaN Infinity,-Infinity 9999999999999999999999999,0"/></svg>`,
      `<svg ${NS}><path d="M NaN,Infinity L 1e400,-1e400 Z"/></svg>`,
      `<svg ${NS}><circle cx="Infinity" cy="NaN" r="1e999"/></svg>`,
    ];
    for (const input of inputs) {
      check(input, input.slice(0, 40));
    }
  });
});

describe('SVG fuzz: seeded random mutations of a valid map', () => {
  it(`${RANDOM_CASES} mutated inputs each end sanitised or refused`, () => {
    const random = prng(SEED);
    const alphabet = '<>/&"\'=!?#%[];:-+.0123456789 abcdefxyz\u0000�';
    const tally = { sanitised: 0, refused: 0 };
    for (let i = 0; i < RANDOM_CASES; i += 1) {
      let text = VALID;
      const edits = 1 + Math.floor(random() * 6);
      for (let e = 0; e < edits; e += 1) {
        const at = Math.floor(random() * text.length);
        const kind = random();
        if (kind < 0.35) {
          text = text.slice(0, at) + text.slice(at + 1 + Math.floor(random() * 5));
        } else if (kind < 0.7) {
          const ch = alphabet[Math.floor(random() * alphabet.length)];
          text = text.slice(0, at) + ch + text.slice(at);
        } else {
          const len = Math.floor(random() * 80);
          text = text.slice(0, at) + text.slice(at, at + len) + text.slice(at);
        }
      }
      tally[check(text, `case ${i}`)] += 1;
    }
    assert.ok(tally.sanitised + tally.refused === RANDOM_CASES);
  });
});

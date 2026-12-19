import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate, parse } from '../../../src/shared/svg/index.js';
import { doc, errorsFor, fixture, VALID_BODY } from './helpers.js';

// Adds data-section and data-line unless the caller sets them.
const line = (attrs, points = '0,0 40,0 40,10 0,10') => {
  const base = `${attrs.includes('data-section=') ? '' : 'data-section="A" '}${attrs.includes('data-line=') ? '' : 'data-line="1" '}`;
  return `<g data-layer="lines"><polygon id="l-x" data-kind="line" ${base}${attrs} points="${points}"/></g>`;
};
const LINE_OK = 'data-side="single" data-start="0" data-end="2" data-grave-count="3"';

test('a valid synthetic map has no errors and no warnings', () => {
  const result = validate(parse(fixture('valid-map.svg')));
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
});

test('the minimal valid body passes', () => {
  assert.deepEqual(validate(doc(VALID_BODY)).errors, []);
});

// Rule 1: allowed elements, attributes and schema version.
test('rule 1 fails on a disallowed element and on a missing schema version', () => {
  assert.ok(errorsFor(validate(doc(`${VALID_BODY}<image href="x"/>`)), 1) >= 1);
  assert.ok(errorsFor(validate(doc(VALID_BODY, '')), 1) >= 1);
});

test('rule 1 passes with the schema version and allowed content', () => {
  assert.equal(errorsFor(validate(doc(VALID_BODY)), 1), 0);
});

test('rule 1 allows grave line entry and headstone edge attributes', () => {
  const withEdgeAttributes = line(
    'data-side="single" data-start="0" data-end="2" data-entry-edge="0" data-headstone-edge="2"',
  );
  assert.equal(errorsFor(validate(doc(withEdgeAttributes)), 1), 0);
});

test('rule 1 fails on a disallowed attribute', () => {
  assert.ok(
    errorsFor(
      validate(doc(VALID_BODY.replace('data-line="1"', 'data-line="1" tabindex="0"'))),
      1,
    ) >= 1,
  );
});

// Rule 2: layer kinds, placement and matching data-kind.
test('rule 2 fails on an unknown layer name and on a duplicate layer', () => {
  assert.ok(errorsFor(validate(doc('<g data-layer="weather"/>')), 2) >= 1);
  assert.ok(errorsFor(validate(doc(`${VALID_BODY}<g data-layer="lines"/>`)), 2) >= 1);
});

test('rule 2 passes when each layer appears once with matching kinds', () => {
  assert.equal(errorsFor(validate(doc(VALID_BODY)), 2), 0);
});

test('rule 2 fails on a drawn element with no data-kind', () => {
  assert.ok(
    errorsFor(validate(doc('<g data-layer="buildings"><polygon points="0,0 1,0 1,1"/></g>')), 2) >=
      1,
  );
});

test('rule 2 fails on a drawn element outside any layer', () => {
  assert.ok(
    errorsFor(validate(doc('<polygon data-kind="building" points="0,0 1,0 1,1"/>')), 2) >= 1,
  );
});

test('rule 2 fails when a kind sits in the wrong layer, including drawing in background', () => {
  const wrong = '<g data-layer="trees"><polygon data-kind="building" points="0,0 1,0 1,1"/></g>';
  assert.ok(errorsFor(validate(doc(wrong)), 2) >= 1);
  const inBackground =
    '<g data-layer="background"><polygon data-kind="section" points="0,0 1,0 1,1"/></g>';
  assert.ok(errorsFor(validate(doc(inBackground)), 2) >= 1);
});

test('rule 2 fails when a layer group is nested rather than a direct child', () => {
  assert.ok(errorsFor(validate(doc('<g><g data-layer="lines"/></g>')), 2) >= 1);
});

// Rule 3: unique ids.
test('rule 3 fails on a duplicate id and passes on unique ids', () => {
  const dup = `${VALID_BODY}<g data-layer="buildings"><polygon id="s-A" data-kind="building" points="0,0 1,0 1,1"/></g>`;
  assert.ok(errorsFor(validate(doc(dup)), 3) >= 1);
  assert.equal(errorsFor(validate(doc(VALID_BODY)), 3), 0);
});

// Rule 4: rows use the modern single-row representation.
test('rule 4 passes multiple single rows', () => {
  const twice = `<g data-layer="lines">
    <polygon id="t1" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="0" data-end="2" points="0,0 4,0 4,4"/>
    <polygon id="t2" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="0" data-end="2" points="0,5 4,5 4,9"/>
  </g>`;
  assert.equal(errorsFor(validate(doc(twice)), 4), 0);
});

test('rule 4 passes legacy a/b rows for migration compatibility', () => {
  assert.equal(
    errorsFor(validate(doc(line('data-section="A" data-side="a" data-start="0" data-end="2"'))), 4),
    0,
  );
  assert.equal(
    errorsFor(validate(doc(line('data-section="A" data-side="b" data-start="0" data-end="2"'))), 4),
    0,
  );
});

test('rule 4 warns about duplicate display line labels and generated split labels', () => {
  const duplicates = `<g data-layer="lines">
    <polygon id="t1" data-kind="line" data-section="A" data-line="1" data-line-label="1a" data-side="single" data-start="0" data-end="2" points="0,0 4,0 4,4"/>
    <polygon id="t2" data-kind="line" data-section="A" data-line="2" data-line-label="1a" data-side="single" data-start="0" data-end="2" points="0,5 4,5 4,9"/>
    <polygon id="t3" data-kind="line" data-section="A" data-line="3" data-line-label="1a-dupl" data-side="single" data-start="0" data-end="2" points="0,10 4,10 4,14"/>
  </g>`;
  const result = validate(doc(duplicates));
  assert.equal(
    result.warnings.filter((warning) => warning.rule === 'duplicate-line-number').length,
    2,
  );
});

test('rule 4 fails a line with a missing or unknown side', () => {
  assert.ok(errorsFor(validate(doc(line('data-section="A" data-start="0" data-end="2"'))), 4) >= 1);
  assert.ok(
    errorsFor(
      validate(doc(line('data-section="A" data-side="c" data-start="0" data-end="2"'))),
      4,
    ) >= 1,
  );
});

// Rule 5: polygon size, edge indices and grave counts.
test('rule 5 passes a valid line', () => {
  assert.equal(errorsFor(validate(doc(line(LINE_OK))), 5), 0);
});

test('rule 5 fails a polygon with fewer than 3 points', () => {
  assert.ok(errorsFor(validate(doc(line(LINE_OK, '0,0 1,1'))), 5) >= 1);
});

test('rule 5 fails an edge index out of range, equal, or missing', () => {
  assert.ok(
    errorsFor(
      validate(
        doc(
          line(
            'data-section="A" data-side="single" data-start="0" data-end="4" data-grave-count="3"',
          ),
        ),
      ),
      5,
    ) >= 1,
  );
  assert.ok(
    errorsFor(
      validate(
        doc(
          line(
            'data-section="A" data-side="single" data-start="1" data-end="1" data-grave-count="3"',
          ),
        ),
      ),
      5,
    ) >= 1,
  );
  assert.ok(
    errorsFor(
      validate(doc(line('data-section="A" data-side="single" data-end="2" data-grave-count="3"'))),
      5,
    ) >= 1,
  );
});

test('rule 5 fails a grave count of 0 or a non-integer', () => {
  assert.ok(
    errorsFor(
      validate(
        doc(
          line(
            'data-section="A" data-side="single" data-start="0" data-end="2" data-grave-count="0"',
          ),
        ),
      ),
      5,
    ) >= 1,
  );
  assert.ok(
    errorsFor(
      validate(
        doc(
          line(
            'data-section="A" data-side="single" data-start="0" data-end="2" data-grave-count="2.5"',
          ),
        ),
      ),
      5,
    ) >= 1,
  );
});

test('a line without data-grave-count is a warning, not an error', () => {
  const result = validate(
    doc(line('data-section="A" data-side="single" data-start="0" data-end="2"')),
  );
  assert.equal(errorsFor(result, 5), 0);
  assert.ok(result.warnings.some((w) => w.rule === 'no-grave-count'));
});

// Rule 6: grave points.
test('rule 6 passes a grave point on an existing line', () => {
  assert.equal(errorsFor(validate(doc(VALID_BODY)), 6), 0);
});

test('rule 6 fails a grave point naming no existing line', () => {
  const orphan = VALID_BODY.replace('data-line="1" data-grave="1"', 'data-line="9" data-grave="1"');
  assert.ok(errorsFor(validate(doc(orphan)), 6) >= 1);
});

test('rule 6 fails grave 0 and slot c, and accepts slots a and b', () => {
  const zero = VALID_BODY.replace('data-grave="1"', 'data-grave="0"');
  assert.ok(errorsFor(validate(doc(zero)), 6) >= 1);
  const slotC = VALID_BODY.replace('data-grave="1"', 'data-grave="1" data-slot="c"');
  assert.ok(errorsFor(validate(doc(slotC)), 6) >= 1);
  const slotB = VALID_BODY.replace('data-grave="1"', 'data-grave="1" data-slot="b"');
  assert.equal(errorsFor(validate(doc(slotB)), 6), 0);
});

test('errors carry the rule number and the element id where there is one', () => {
  const result = validate(
    doc(
      line('data-section="A" data-side="single" data-start="0" data-end="0" data-grave-count="3"'),
    ),
  );
  const issue = result.errors.find((e) => e.rule === 5);
  assert.ok(issue);
  assert.equal(issue.id, 'l-x');
  assert.equal(typeof issue.message, 'string');
});

test('two grave points for one place give a duplicate-grave-point warning', () => {
  const second =
    '<circle id="g-A-1-1b" data-kind="grave" data-section="A" data-line="1" data-grave="1" data-slot="b" cx="2" cy="2" r="1"/>';
  const body = VALID_BODY.replace('cx="1" cy="1" r="1"/>', `cx="1" cy="1" r="1"/>${second}`);
  const result = validate(doc(body));
  assert.equal(result.errors.length, 0);
  assert.ok(result.warnings.some((w) => w.rule === 'duplicate-grave-point'));
});

test('curved shape and road edge metadata is validated', () => {
  const curved = doc(`<g data-layer="areas">
    <path id="a-1" data-kind="area" data-area-kind="gravel"
      data-shape-points='[{"x":0,"y":0},{"x":10,"y":0},{"x":10,"y":10}]'
      data-curve-edges='[{"c1":{"x":3,"y":2},"c2":{"x":7,"y":2}},null,null]'
      d="M0,0C3,2 7,2 10,0L10,10L0,0Z"/>
  </g>`);
  assert.equal(errorsFor(validate(curved), 7), 0);
  const invalid = doc(`<g data-layer="areas">
    <path id="a-2" data-kind="area" data-area-kind="sand"
      data-shape-points='[{"x":0,"y":0},{"x":10,"y":0},{"x":10,"y":10}]'
      data-curve-edges='[]'
      d="M0,0L10,0L10,10Z"/>
  </g>`);
  assert.ok(errorsFor(validate(invalid), 7) >= 2);

  const road = doc(`<g data-layer="roads">
    <path id="r-1" data-kind="road" d="M0,0L10,0"
      data-road-edge-curves='{"left":[null],"right":[null]}'/>
  </g>`);
  assert.equal(errorsFor(validate(road), 7), 0);
  road.getElementById('r-1').setAttribute('data-road-edge-curves', '{"left":[],"right":[]}');
  assert.ok(errorsFor(validate(road), 7) >= 1);
});

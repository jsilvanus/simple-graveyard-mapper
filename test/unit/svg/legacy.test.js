import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SvgError,
  importSvgMap,
  legacyImport,
  parse,
  preserveBackgroundLayer,
  validate,
} from '../../../src/shared/svg/index.js';
import { fixture } from './helpers.js';

test('legacy import of a three-section fixture with a wrong viewBox', () => {
  const { svgText, report } = legacyImport(fixture('legacy-three-sections.svg'));
  assert.equal(report.sections, 3);

  // The old viewBox was 0 0 10 10. The real bounds are much larger, and they are used now.
  assert.equal(report.viewBox.before, '0 0 10 10');
  assert.equal(report.viewBox.after, '100 100 350 240');

  const doc = parse(svgText);
  assert.equal(doc.documentElement.getAttribute('viewBox'), '100 100 350 240');
  assert.equal(doc.documentElement.getAttribute('data-sigma-schema'), '1');
});

test('legacy import writes one sections layer with section kind, labels and stable ids', () => {
  const { svgText } = legacyImport(fixture('legacy-three-sections.svg'));
  const doc = parse(svgText);
  const layers = Array.from(doc.documentElement.childNodes).filter((n) => n.nodeType === 1);
  assert.equal(layers.length, 1);
  assert.equal(layers[0].getAttribute('data-layer'), 'sections');

  const sections = Array.from(layers[0].childNodes).filter((n) => n.nodeType === 1);
  assert.deepEqual(
    sections.map((s) => [
      s.getAttribute('id'),
      s.getAttribute('data-kind'),
      s.getAttribute('data-section'),
    ]),
    [
      ['s-I', 'section', 'I'],
      ['s-II', 'section', 'II'],
      ['s-III', 'section', 'III'],
    ],
  );
});

test('legacy import output passes the same validator as a save', () => {
  const { svgText, report } = legacyImport(fixture('legacy-three-sections.svg'));
  assert.deepEqual(report.validation.errors, []);
  assert.deepEqual(validate(parse(svgText)).errors, []);
});

test('legacy import reports stripped content and dropped shapes', () => {
  const { report } = legacyImport(fixture('legacy-three-sections.svg'));
  assert.ok(report.removed.some((r) => r.kind === 'element' && r.name === 'style'));
  assert.ok(report.removed.some((r) => r.kind === 'attribute' && r.name === 'transform'));
  assert.ok(report.removed.some((r) => r.kind === 'element' && r.name === 'image'));
  assert.ok(report.dropped.some((d) => d.reason.includes('no data-osasto')));
  assert.ok(report.warnings.some((w) => w.includes('transform')));
});

test('legacy import keeps the coordinates and does not rewrite them', () => {
  const { svgText } = legacyImport(fixture('legacy-three-sections.svg'));
  assert.match(svgText, /d="M200 200 L300 200 L300 260 L200 260 Z"/);
});

test('legacy import makes stable ids unique for repeated labels', () => {
  const legacy = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">
    <path data-osasto="II" d="M0 0 L10 0 L10 10 Z"/>
    <path data-osasto="II" d="M20 0 L30 0 L30 10 Z"/>
  </svg>`;
  const { svgText, report } = legacyImport(legacy);
  assert.match(svgText, /id="s-II"/);
  assert.match(svgText, /id="s-II-2"/);
  assert.ok(report.warnings.some((w) => w.includes('"II" appears 2 times')));
});

test('legacy import reads polygons with data-osasto', () => {
  const legacy = `<svg xmlns="http://www.w3.org/2000/svg"><polygon data-osasto="Z" points="0,0 10,0 10,5"/></svg>`;
  const { svgText } = legacyImport(legacy);
  assert.match(svgText, /d="M0 0 L10 0 L10 5 Z"/);
});

test('legacy import refuses a file without section shapes', () => {
  assert.throws(
    () => legacyImport('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L1 1"/></svg>'),
    (e) => e instanceof SvgError && e.code === 'no_sections',
  );
});

test('legacy import refuses a DOCTYPE, like parse does', () => {
  assert.throws(
    () => legacyImport(fixture('doctype.svg')),
    (e) => e.code === 'doctype',
  );
});

test('importSvgMap accepts schema-1 SVG with lines and no sections, preserving existing background', () => {
  const schema1 = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 11950 8944" data-sigma-schema="1">
    <g data-layer="background" data-name="Background" data-visible-default="true" data-sort="0"/>
    <g data-layer="sections" data-name="Sections" data-visible-default="true" data-sort="1"/>
    <g data-layer="lines" data-name="Lines" data-visible-default="true" data-sort="2">
      <polygon id="l-UNLABELED-1-single" data-kind="line" data-section="UNLABELED" data-line="1" data-side="single" data-start="0" data-end="2" data-grave-count="10" points="10,10 100,10 100,40 10,40"/>
    </g>
  </svg>`;
  const existing = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
    <g data-layer="background" data-name="Background" data-visible-default="true" data-sort="0" data-tileset="ts-1" data-dx="0" data-dy="0" data-scale="1" data-opacity="0.8"/>
  </svg>`;
  const res = importSvgMap(schema1);
  assert.equal(res.isSchema1, true);
  assert.equal(res.report.validation.errors.length, 0);
  assert.match(res.svgText, /l-UNLABELED-1-single/);

  const merged = preserveBackgroundLayer(existing, res.svgText);
  assert.match(merged, /data-tileset="ts-1"/);
  assert.match(merged, /l-UNLABELED-1-single/);

  const legacyOut = importSvgMap(fixture('legacy-three-sections.svg'));
  assert.equal(legacyOut.isSchema1, false);
  const mergedLegacy = preserveBackgroundLayer(existing, legacyOut.svgText);
  assert.match(mergedLegacy, /data-tileset="ts-1"/);
  assert.match(mergedLegacy, /data-layer="sections"/);
});

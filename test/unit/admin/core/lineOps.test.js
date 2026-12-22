import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize, estimatePlace, index } from '../../../../src/shared/svg/index.js';
import { createHistory } from '../../../../src/web/admin/core/commands.js';
import { getPoints, resolve } from '../../../../src/web/admin/core/editOps.js';
import { walkElements } from '../../../../src/shared/svg/xml.js';
import { findAdjacentRows } from '../../../../src/web/admin/core/rowCascadeOps.js';
import {
  allocateLineNumber,
  assignSectionContentsCommand,
  createFeatureElementCommand,
  createGravePointCommand,
  createRowCommand,
  flipRowCommand,
  migrateLegacySplitRowsCommand,
  moveGravePointCommand,
  rowTicks,
  sectionAt,
  setGraveStartEdgeCommand,
  shortestEdgePair,
  splitRowIntoRowsCommand,
  splitRowCommand,
} from '../../../../src/web/admin/core/lineOps.js';

const BASE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
  <g data-layer="sections" data-visible-default="true" data-sort="1">
    <polygon id="s-II" data-kind="section" data-section="II" points="0,0 500,0 500,500 0,500"/>
  </g>
  <g data-layer="lines" data-visible-default="true" data-sort="2"/>
  <g data-layer="graves" data-visible-default="false" data-sort="3"/>
  <g data-layer="buildings" data-visible-default="true" data-sort="4"/>
  <g data-layer="statues" data-visible-default="true" data-sort="5"/>
  <g data-layer="paths" data-visible-default="true" data-sort="6"/>
</svg>`;

const RECT = [
  { x: 10, y: 10 },
  { x: 110, y: 10 },
  { x: 110, y: 20 },
  { x: 10, y: 20 },
];

/** A map with one row. New ids are random, so the row is given a fixed id for the tests. */
function docWithRow() {
  const doc = parse(BASE);
  const history = createHistory();
  const command = createRowCommand(doc, { section: 'II', line: 12, points: RECT });
  history.execute(command, doc);
  resolve(doc, command.id).setAttribute('id', 'l-II-12-single');
  return { doc, history };
}

/** The row on this line with this side (ids of new rows are random, so the tests find them so). */
function rowOn(doc, line, side) {
  return (
    [...walkElements(doc.documentElement)].find(
      (node) =>
        node.getAttribute('data-kind') === 'line' &&
        node.getAttribute('data-line') === String(line) &&
        node.getAttribute('data-side') === side,
    ) ?? null
  );
}

test('shortestEdgePair picks the two shortest edges of a rectangle', () => {
  const { start, end } = shortestEdgePair(RECT);
  assert.notEqual(start, end);
  // edges: 0 long (100), 1 short (10), 2 long (100), 3 short (10)
  assert.deepEqual([start, end].sort(), [1, 3]);
});

test('createRowCommand writes a single row with start and end, and undo removes it', () => {
  const { doc, history } = docWithRow();
  const row = resolve(doc, 'l-II-12-single');
  assert.equal(row.getAttribute('data-kind'), 'line');
  assert.equal(row.getAttribute('data-side'), 'single');
  assert.equal(row.getAttribute('data-start') !== row.getAttribute('data-end'), true);
  history.undo(doc);
  assert.equal(resolve(doc, 'l-II-12-single'), null);
});

test('createRowCommand takes the shorter opposite pair as ends, not the parallel pair', () => {
  const doc = parse(BASE);
  const trapezoid = [
    { x: 0, y: 0 },
    { x: 0, y: 10 },
    { x: 6, y: 9 },
    { x: 6, y: 0 },
  ];
  const shortest = shortestEdgePair(trapezoid);
  assert.deepEqual([shortest.start, shortest.end].sort(), [1, 3]);
  const command = createRowCommand(doc, {
    section: 'II',
    line: 13,
    points: trapezoid,
  });
  createHistory().execute(command, doc);
  const row = resolve(doc, command.id);
  assert.equal(row.getAttribute('data-start'), '1');
  assert.equal(row.getAttribute('data-end'), '3');
  assert.equal(row.getAttribute('data-entry-edge'), '1');
  assert.equal(row.getAttribute('data-headstone-edge'), '3');
});

test('createRowCommand keeps ambiguous square end metadata on opposite edges', () => {
  const doc = parse(BASE);
  const command = createRowCommand(doc, {
    section: 'II',
    line: 14,
    points: [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 4 },
      { x: 0, y: 4 },
    ],
  });
  createHistory().execute(command, doc);
  const row = resolve(doc, command.id);
  assert.equal(
    Math.abs(Number(row.getAttribute('data-start')) - Number(row.getAttribute('data-end'))),
    2,
  );
});

test('allocateLineNumber preserves numeric line space for text labels', () => {
  const { doc } = docWithRow();
  assert.equal(allocateLineNumber(doc, 'II', '12a'), 13);
  assert.equal(allocateLineNumber(doc, 'II', 'A1'), 1);
  assert.equal(allocateLineNumber(doc, 'III', '2a'), 2);
});

test('sectionAt finds the section under a point', () => {
  const doc = parse(BASE);
  assert.equal(sectionAt(doc, { x: 100, y: 100 }), 'II');
  assert.equal(sectionAt(doc, { x: 900, y: 900 }), null);
});

test('row adjacency works with the XML document used by the editor', () => {
  const { doc } = docWithRow();
  assert.deepEqual(findAdjacentRows(doc, 'l-II-12-single'), []);
});

test('splitRowCommand yields a and b with the same midline, and undo restores the original', () => {
  const { doc, history } = docWithRow();
  history.execute(splitRowCommand(doc, 'l-II-12-single'), doc);
  assert.equal(resolve(doc, 'l-II-12-single'), null);
  const a = rowOn(doc, 12, 'a');
  const b = rowOn(doc, 12, 'b');
  assert.equal(a.getAttribute('data-midline'), b.getAttribute('data-midline'));
  assert.equal(a.getAttribute('data-side'), 'a');
  assert.equal(b.getAttribute('data-side'), 'b');
  assert.ok(getPoints(a).length >= 3);
  history.undo(doc);
  assert.ok(resolve(doc, 'l-II-12-single'));
  assert.equal(rowOn(doc, 12, 'a'), null);
});

test('splitRowIntoRowsCommand replaces one row with numbered grave lines and supports undo', () => {
  const { doc, history } = docWithRow();
  const original = resolve(doc, 'l-II-12-single');
  const later = doc.createElementNS('http://www.w3.org/2000/svg', 'polygon');
  later.setAttribute('id', 'l-II-13-single');
  later.setAttribute('data-kind', 'line');
  later.setAttribute('data-section', 'II');
  later.setAttribute('data-line', '13');
  later.setAttribute('data-side', 'single');
  later.setAttribute('points', '10,30 110,30 110,40 10,40');
  original.parentNode.appendChild(later);
  original.setAttribute('data-grave-count', '6');
  original.setAttribute('data-line-label', '12a');
  original.setAttribute('data-note', 'Keep with first line');

  const command = splitRowIntoRowsCommand(doc, 'l-II-12-single', 3);
  history.execute(command, doc);

  assert.equal(rowOn(doc, 12, 'single').getAttribute('data-line'), '12');
  assert.equal(rowOn(doc, 12, 'single').getAttribute('data-note'), 'Keep with first line');
  assert.equal(rowOn(doc, 13, 'single').getAttribute('data-line'), '13');
  assert.equal(rowOn(doc, 14, 'single').getAttribute('data-line'), '14');
  for (const line of [12, 13, 14]) {
    assert.equal(rowOn(doc, line, 'single').getAttribute('data-grave-count'), '6');
  }
  assert.equal(rowOn(doc, 12, 'single').getAttribute('data-line-label'), '12a');
  assert.equal(rowOn(doc, 13, 'single').getAttribute('data-line-label'), '12a-dupl');
  assert.equal(rowOn(doc, 14, 'single').getAttribute('data-line-label'), '12a-dupl-a');
  assert.equal(later.getAttribute('data-line'), '15');
  // The shifted row keeps its id: only its number moves.
  assert.equal(later.getAttribute('id'), 'l-II-13-single');

  history.undo(doc);
  assert.equal(resolve(doc, 'l-II-12-single'), original);
  assert.equal(resolve(doc, 'l-II-13-single'), later);
  assert.equal(later.getAttribute('data-line'), '13');
  assert.equal(later.getAttribute('id'), 'l-II-13-single');
});

test('migrateLegacySplitRowsCommand merges a/b pairs into single rows and supports undo', () => {
  const doc =
    parse(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
    <g data-layer="lines" data-visible-default="true" data-sort="1">
      <polygon id="l-II-12-a" data-kind="line" data-section="II" data-line="12" data-side="a" data-start="0" data-end="2" data-grave-count="5" data-midline="60,10 60,20" points="10,10 60,10 60,20 10,20"/>
      <polygon id="l-II-12-b" data-kind="line" data-section="II" data-line="12" data-side="b" data-start="0" data-end="2" data-grave-count="5" data-midline="60,10 60,20" points="60,10 110,10 110,20 60,20"/>
    </g>
  </svg>`);
  const history = createHistory();
  const migration = migrateLegacySplitRowsCommand(doc);
  assert.equal(migration.migratedCount, 1);
  history.execute(migration, doc);

  const single = resolve(doc, 'l-II-12-single');
  assert.ok(single);
  assert.equal(single.getAttribute('data-side'), 'single');
  assert.equal(single.getAttribute('data-grave-count'), '5');
  assert.equal(single.hasAttribute('data-midline'), false);
  assert.equal(resolve(doc, 'l-II-12-a'), null);
  assert.equal(resolve(doc, 'l-II-12-b'), null);

  history.undo(doc);
  assert.ok(resolve(doc, 'l-II-12-a'));
  assert.ok(resolve(doc, 'l-II-12-b'));
  assert.equal(resolve(doc, 'l-II-12-single'), null);
});

test('migrateLegacySplitRowsCommand normalizes a lone legacy side', () => {
  const doc =
    parse(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
      <g data-layer="lines">
        <polygon id="l-A-1-a" data-kind="line" data-section="A" data-line="1" data-side="a" data-start="0" data-end="2" data-midline="0,5 40,5" points="0,0 40,0 40,5 0,5"/>
      </g>
    </svg>`);
  const history = createHistory();
  const migration = migrateLegacySplitRowsCommand(doc);
  assert.equal(migration.migratedCount, 1);
  history.execute(migration, doc);

  const single = resolve(doc, 'l-A-1-single');
  assert.ok(single);
  assert.equal(single.getAttribute('data-side'), 'single');
  assert.equal(single.hasAttribute('data-midline'), false);

  history.undo(doc);
  assert.ok(resolve(doc, 'l-A-1-a'));
  assert.equal(resolve(doc, 'l-A-1-a').getAttribute('data-side'), 'a');
  assert.equal(resolve(doc, 'l-A-1-a').getAttribute('data-midline'), '0,5 40,5');
});

test('flipRowCommand swaps start and end and undo restores them', () => {
  const { doc, history } = docWithRow();
  const row = resolve(doc, 'l-II-12-single');
  const before = [row.getAttribute('data-start'), row.getAttribute('data-end')];
  history.execute(flipRowCommand(doc, 'l-II-12-single'), doc);
  assert.deepEqual(
    [row.getAttribute('data-start'), row.getAttribute('data-end')],
    [before[1], before[0]],
  );
  history.undo(doc);
  assert.deepEqual([row.getAttribute('data-start'), row.getAttribute('data-end')], before);
});

test('setGraveStartEdgeCommand makes the chosen side the grave numbering start', () => {
  const { doc, history } = docWithRow();
  const row = resolve(doc, 'l-II-12-single');
  row.setAttribute('data-grave-count', '2');
  history.execute(setGraveStartEdgeCommand(doc, row.getAttribute('id'), 3), doc);

  assert.equal(row.getAttribute('data-start'), '3');
  assert.equal(row.getAttribute('data-end'), '1');
  assert.equal(estimatePlace(index(doc).lines[0], 1).point.x, 10);
});

test('setGraveStartEdgeCommand uses the opposite edge for a trapezoid', () => {
  const doc = parse(BASE);
  const trapezoid = [
    { x: 0, y: 0 },
    { x: 0, y: 10 },
    { x: 6, y: 9 },
    { x: 6, y: 0 },
  ];
  const history = createHistory();
  const command = createRowCommand(doc, { section: 'II', line: 15, points: trapezoid });
  history.execute(command, doc);
  const row = resolve(doc, command.id);
  history.execute(setGraveStartEdgeCommand(doc, row.getAttribute('id'), 1), doc);

  assert.equal(row.getAttribute('data-start'), '1');
  assert.equal(row.getAttribute('data-end'), '3');
});

test('ticks match estimatePlace for the same row', () => {
  const { doc } = docWithRow();
  const row = resolve(doc, 'l-II-12-single');
  row.setAttribute('data-grave-count', '10');
  const ticks = rowTicks(row);
  assert.equal(ticks.length, 10);
  const idx = index(doc).lines.find((r) => r.id === 'l-II-12-single');
  for (const tick of ticks) {
    const expected = estimatePlace(idx, tick.place).point;
    assert.ok(Math.abs(expected.x - tick.x) < 0.01);
    assert.ok(Math.abs(expected.y - tick.y) < 0.01);
  }
});

test('grave point id format, slot, and move', () => {
  const doc = parse(BASE);
  const history = createHistory();
  history.execute(
    createGravePointCommand(doc, { section: 'II', line: 12, place: 7, slot: 'a', x: 50, y: 15 }),
    doc,
  );
  const g = [...walkElements(doc.documentElement)].find(
    (node) => node.getAttribute('data-kind') === 'grave' && node.getAttribute('data-slot') === 'a',
  );
  assert.match(g.getAttribute('id'), /^g-II-12-7-a-[a-z0-9]{8}$/);
  assert.equal(g.getAttribute('data-grave'), '7');
  assert.equal(g.getAttribute('data-slot'), 'a');
  history.execute(moveGravePointCommand(doc, g.getAttribute('id'), { x: 60, y: 16 }), doc);
  assert.equal(g.getAttribute('cx'), '60');
  assert.throws(() =>
    createGravePointCommand(doc, { section: 'II', line: 12, place: 1, slot: 'c', x: 0, y: 0 }),
  );
});

test('feature elements sit in their layer with data-feature and data-name', () => {
  const doc = parse(BASE);
  const history = createHistory();
  history.execute(
    createFeatureElementCommand(doc, {
      kind: 'statue',
      featureId: 'f1',
      name: 'Patsas',
      point: { x: 20, y: 30 },
    }),
    doc,
  );
  history.execute(
    createFeatureElementCommand(doc, {
      kind: 'path',
      featureId: 'f2',
      name: 'Polku',
      points: [
        { x: 0, y: 0 },
        { x: 40, y: 40 },
      ],
    }),
    doc,
  );
  const idx = index(doc);
  const statue = idx.features.find((f) => f.feature === 'f1');
  assert.equal(statue.layer, 'statues');
  assert.equal(statue.tag, 'circle');
  assert.equal(idx.features.find((f) => f.feature === 'f2').tag, 'polyline');
  assert.throws(() =>
    createFeatureElementCommand(doc, { kind: 'line', featureId: 'x', name: 'x', points: RECT }),
  );
});

test('the document serialises after edits', () => {
  const { doc } = docWithRow();
  assert.match(serialize(doc), /data-side="single"/);
});

test('assignSectionContentsCommand maps rows and graves inside section and supports undo', () => {
  const doc =
    parse(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500" data-sigma-schema="1">
    <g data-layer="sections" data-name="Sections" data-visible-default="true" data-sort="1"/>
    <g data-layer="lines" data-name="Lines" data-visible-default="true" data-sort="2">
      <polygon id="l-UNLABELED-1-a" data-kind="line" data-section="UNLABELED" data-line="1" data-side="a" data-start="0" data-end="2" data-grave-count="5" points="20,20 80,20 80,40 20,40"/>
      <polygon id="l-UNLABELED-1-b" data-kind="line" data-section="UNLABELED" data-line="1" data-side="b" data-start="0" data-end="2" data-grave-count="5" points="20,40 80,40 80,60 20,60"/>
      <polygon id="l-UNLABELED-2-single" data-kind="line" data-section="UNLABELED" data-line="2" data-side="single" data-start="0" data-end="2" data-grave-count="3" points="300,300 360,300 360,320 300,320"/>
    </g>
    <g data-layer="graves" data-name="Graves" data-visible-default="false" data-sort="3">
      <circle id="g-UNLABELED-1-2" data-kind="grave" data-section="UNLABELED" data-line="1" data-grave="2" cx="40" cy="30" r="1"/>
    </g>
  </svg>`);
  const cmd = assignSectionContentsCommand(doc, 'IVB', [
    { x: 0, y: 0 },
    { x: 150, y: 0 },
    { x: 150, y: 150 },
    { x: 0, y: 150 },
  ]);
  assert.ok(cmd);
  assert.deepEqual(cmd.count, { rows: 2, graves: 1 });
  const h = createHistory();
  h.execute(cmd, doc);
  const idx = index(doc);
  // The moved rows and graves keep their ids: only their section and number change.
  assert.equal(idx.lines.find((l) => l.id === 'l-UNLABELED-1-a')?.section, 'IVB');
  assert.equal(idx.lines.find((l) => l.id === 'l-UNLABELED-1-b')?.section, 'IVB');
  assert.equal(idx.lines.find((l) => l.id === 'l-UNLABELED-2-single')?.section, 'UNLABELED');
  assert.match(serialize(doc), /data-section="IVB"[^>]*id="g-UNLABELED-1-2"/);
  h.undo(doc);
  assert.match(serialize(doc), /id="l-UNLABELED-1-a"/);
  assert.match(serialize(doc), /id="g-UNLABELED-1-2"/);
});

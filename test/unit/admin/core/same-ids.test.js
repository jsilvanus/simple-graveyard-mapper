import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../../../src/shared/svg/index.js';
import { createHistory } from '../../../../src/web/admin/core/commands.js';
import {
  addBackgroundItemCommand,
  createSectionCommand,
  newElementId,
} from '../../../../src/web/admin/core/editOps.js';
import {
  createFeatureElementCommand,
  createGravePointCommand,
  createMultiRowsCommand,
  createRowCommand,
  migrateLegacySplitRowsCommand,
  splitRowCommand,
} from '../../../../src/web/admin/core/lineOps.js';
import { walkElements } from '../../../../src/shared/svg/xml.js';

const BASE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
  <g data-layer="background" data-visible-default="true" data-sort="0"/>
  <g data-layer="sections" data-visible-default="true" data-sort="1">
    <polygon id="s-II" data-kind="section" data-section="II" points="0,0 500,0 500,500 0,500"/>
  </g>
  <g data-layer="lines" data-visible-default="true" data-sort="2">
    <polygon id="l-II-12-single" data-kind="line" data-section="II" data-line="12" data-side="single" data-start="0" data-end="2" data-grave-count="3" points="10,10 110,10 110,20 10,20"/>
  </g>
  <g data-layer="graves" data-visible-default="false" data-sort="3"/>
  <g data-layer="buildings" data-visible-default="true" data-sort="4"/>
  <g data-layer="statues" data-visible-default="true" data-sort="5"/>
  <g data-layer="paths" data-visible-default="true" data-sort="6"/>
</svg>`;

const RECT = [
  { x: 10, y: 40 },
  { x: 110, y: 40 },
  { x: 110, y: 50 },
  { x: 10, y: 50 },
];
const SQUARE = [
  { x: 200, y: 200 },
  { x: 300, y: 200 },
  { x: 300, y: 300 },
];

function idsOf(doc) {
  return new Set(
    [...walkElements(doc.documentElement)].map((el) => el.getAttribute('id')).filter(Boolean),
  );
}

/** The ids that executing the command added to the document. */
function addedBy(doc, command) {
  const before = idsOf(doc);
  createHistory().execute(command, doc);
  return [...idsOf(doc)].filter((id) => !before.has(id));
}

// U1: two commands made from equal documents do not pick the same id.
test('U1 every create command picks an id that another editor’s equal document does not', () => {
  const makers = {
    row: (doc) => createRowCommand(doc, { section: 'II', line: 13, points: RECT }),
    multiRows: (doc) =>
      createMultiRowsCommand(doc, { section: 'II', startLine: 13, rowCount: 2, points: RECT }),
    section: (doc) => createSectionCommand(doc, { label: 'II', points: SQUARE }),
    grave: (doc) =>
      createGravePointCommand(doc, { section: 'II', line: 12, place: 2, x: 20, y: 15 }),
    statue: (doc) =>
      createFeatureElementCommand(doc, {
        kind: 'statue',
        featureId: 1,
        name: 'x',
        point: { x: 5, y: 5 },
      }),
    background: (doc) =>
      addBackgroundItemCommand(doc, { 'data-tileset': 'tiles.sigma', 'data-name': 'Map' }),
  };
  for (const [name, make] of Object.entries(makers)) {
    const a = addedBy(parse(BASE), make(parse(BASE)));
    const b = addedBy(parse(BASE), make(parse(BASE)));
    assert.ok(a.length > 0, `${name} adds an element`);
    assert.ok(
      a.every((id) => !b.includes(id)),
      `${name}: ${a.join(', ')} vs ${b.join(', ')}`,
    );
  }
});

test('U1 a split gives its two halves ids that another editor’s equal split does not', () => {
  const a = addedBy(parse(BASE), splitRowCommand(parse(BASE), 'l-II-12-single'));
  const b = addedBy(parse(BASE), splitRowCommand(parse(BASE), 'l-II-12-single'));
  assert.equal(a.length, 2);
  assert.ok(a.every((id) => !b.includes(id)));
});

// U2: redo after undo gives the same id.
test('U2 redo after undo gives the same id', () => {
  const doc = parse(BASE);
  const history = createHistory();
  const command = createRowCommand(doc, { section: 'II', line: 13, points: RECT });
  history.execute(command, doc);
  assert.ok(idsOf(doc).has(command.id));
  history.undo(doc);
  assert.equal(idsOf(doc).has(command.id), false);
  history.redo(doc);
  assert.ok(idsOf(doc).has(command.id), 'the same id comes back on redo');
});

// U3: the fixed ids of legacy and migration paths are the same on equal documents.
test('U3 migration gives the same ids on two equal documents', () => {
  const legacy = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
    <g data-layer="lines" data-visible-default="true" data-sort="2">
      <polygon id="l-II-12-a" data-kind="line" data-section="II" data-line="12" data-side="a" data-start="0" data-end="2" data-grave-count="5" data-midline="60,10 60,20" points="10,10 60,10 60,20 10,20"/>
      <polygon id="l-II-12-b" data-kind="line" data-section="II" data-line="12" data-side="b" data-start="0" data-end="2" data-grave-count="5" data-midline="60,10 60,20" points="60,10 110,10 110,20 60,20"/>
    </g>
  </svg>`;
  const idsAfter = (doc) => {
    const migration = migrateLegacySplitRowsCommand(doc);
    createHistory().execute(migration, doc);
    return [...idsOf(doc)].sort();
  };
  assert.deepEqual(idsAfter(parse(legacy)), idsAfter(parse(legacy)));
  assert.ok(idsAfter(parse(legacy)).includes('l-II-12-single'));
});

// Changing a number keeps the id: a split moves the rows below it and their ids stay.
test('a split keeps the ids of the rows it shifts', () => {
  const doc = parse(BASE);
  const later = doc.createElementNS('http://www.w3.org/2000/svg', 'polygon');
  later.setAttribute('id', 'l-II-13-single');
  later.setAttribute('data-kind', 'line');
  later.setAttribute('data-section', 'II');
  later.setAttribute('data-line', '13');
  later.setAttribute('data-side', 'single');
  later.setAttribute('points', '10,30 110,30 110,40 10,40');
  for (const el of walkElements(doc.documentElement)) {
    if (el.getAttribute('data-layer') === 'lines') el.appendChild(later);
  }
  createHistory().execute(splitRowCommand(doc, 'l-II-12-single'), doc);
  assert.ok(idsOf(doc).has('l-II-13-single'));
  assert.equal(later.getAttribute('data-line'), '13');
});

test('U16 new id suffixes never contain a vowel, so they cannot spell a type word', () => {
  const doc = parse('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  // Every byte value is used in turn, so the suffix covers the whole byte range.
  let counter = 0;
  const random = (bytes) => {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = (counter += 37) % 256;
    return bytes;
  };
  for (let n = 0; n < 40; n += 1) {
    const id = newElementId(doc, 'l-A-9-single', random);
    assert.match(id, /^l-A-9-single-[bcdfghjkmnpqrstvwxz2-9]{8}$/);
    assert.doesNotMatch(id.slice('l-A-9-single-'.length), /[aeiou]/);
  }
});

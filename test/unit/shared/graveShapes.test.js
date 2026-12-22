import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize } from '../../../src/shared/svg/parse.js';
import { addGraveShapes, GRAVE_SHAPE_LAYER } from '../../../src/shared/svg/graveShapes.js';
import { publicView } from '../../../src/shared/svg/publicView.js';

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <g data-layer="lines" data-name="Lines" data-visible-default="true">
    <polygon id="row-1" data-kind="line" data-section="A" data-line="1" data-side="single" data-grave-count="2" points="0,0 10,0 10,10 0,10"/>
  </g>
  <g data-layer="graves" data-name="Graves" data-visible-default="true">
    <circle id="g-1" data-kind="grave" data-section="A" data-line="1" data-grave="1" data-slot="a" cx="2" cy="2" r="1"/>
  </g>
</svg>`;

// A fixed layout standing in for the editor's numbering. Two halves of the row.
const fixedLayout = () => [
  {
    place: 1,
    points: [
      { x: 0, y: 0 },
      { x: 5, y: 0 },
      { x: 5, y: 10 },
      { x: 0, y: 10 },
    ],
  },
  {
    place: 2,
    points: [
      { x: 5, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 5, y: 10 },
    ],
  },
];

test('no layout function leaves the document without a shape layer', () => {
  const doc = parse(SVG);
  assert.equal(addGraveShapes(doc, null), 0);
  assert.equal(serialize(doc).includes(GRAVE_SHAPE_LAYER), false);
});

test('adds one polygon per grave with section, line and place only', () => {
  const doc = parse(SVG);
  assert.equal(addGraveShapes(doc, fixedLayout), 2);
  const text = serialize(doc);
  const shapes = text.match(/<polygon [^>]*data-kind="grave-shape"[^>]*\/>/g);
  assert.equal(shapes.length, 2);
  assert.match(shapes[0], /data-place="1"/);
  assert.match(shapes[0], /data-section="A"/);
  assert.match(shapes[0], /data-line="1"/);
  assert.match(shapes[1], /points="5,0 10,0 10,10 5,10"/);
  // Only geometry and numbers: no grave attributes from the editor, no names.
  assert.equal(/data-name=|data-grave="|data-slot=/.test(shapes.join('')), false);
});

test('running it again replaces the layer rather than doubling it', () => {
  const doc = parse(SVG);
  addGraveShapes(doc, fixedLayout);
  addGraveShapes(doc, fixedLayout);
  const text = serialize(doc);
  assert.equal(text.split(`data-layer="${GRAVE_SHAPE_LAYER}"`).length - 1, 1);
  assert.equal(text.split('data-kind="grave-shape"').length - 1, 2);
});

test('the public view keeps shapes and drops the grave markers', () => {
  const doc = parse(SVG);
  addGraveShapes(doc, fixedLayout);
  const pub = serialize(publicView(doc));
  assert.equal(pub.includes('data-kind="grave-shape"'), true);
  assert.equal(pub.includes('data-kind="grave"'), false);
  assert.equal(pub.includes('data-slot='), false);
});

test('shapes with fewer than three points or no place are skipped', () => {
  const doc = parse(SVG);
  const n = addGraveShapes(doc, () => [
    {
      place: 1,
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
    },
    {
      place: 'x',
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
      ],
    },
  ]);
  assert.equal(n, 0);
});

test('publishedGraveLayout numbers a row from its first place', async () => {
  const { publishedGraveLayout } = await import('../../../src/shared/svg/graveShapes.js');
  const doc = parse(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <g data-layer="lines"><polygon data-kind="line" data-section="A" data-line="2" data-side="single"
      data-grave-count="3" data-place-from="5" data-place-to="7" points="0,0 30,0 30,10 0,10"/></g></svg>`);
  const row = doc.getElementsByTagName('polygon')[0];
  const places = publishedGraveLayout(row).map((g) => g.place);
  assert.deepEqual(places, [5, 6, 7]);
});

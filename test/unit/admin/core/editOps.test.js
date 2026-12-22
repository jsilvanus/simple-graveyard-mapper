import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize } from '../../../../src/shared/svg/index.js';
import { createHistory } from '../../../../src/web/admin/core/commands.js';
import { walkElements } from '../../../../src/shared/svg/xml.js';
import {
  convertPathToPolygonCommand,
  createSectionCommand,
  deleteVertexCommand,
  getPoints,
  insertVertexCommand,
  moveElementCommand,
  moveElementsCommand,
  moveVertexCommand,
  pathToPolygon,
  removeElementCommand,
  setAttributesCommand,
  setBackgroundCommand,
  splitRoadAtCenterPointCommand,
  translatePath,
  uniqueId,
  resolve,
} from '../../../../src/web/admin/core/editOps.js';

const BASE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
  <g data-layer="background" data-name="background" data-visible-default="false" data-sort="0"/>
  <g data-layer="sections" data-name="sections" data-visible-default="true" data-sort="1">
    <polygon id="s-II" data-kind="section" data-section="II" points="0,0 100,0 100,100 0,100"/>
    <path id="s-old" data-kind="section" data-section="old" d="M10 10 C 20 0 40 0 50 10 L 50 50 Z"/>
  </g>
  <g data-layer="lines" data-name="lines" data-visible-default="true" data-sort="2"/>
  <g data-layer="graves" data-name="graves" data-visible-default="false" data-sort="3"/>
</svg>
`;

/** Fresh document for each test. */
function fresh() {
  return parse(BASE);
}

/** Distance from p to the closest point of the open polyline through `points`. */
function distanceToPolyline(p, points) {
  let best = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    best = Math.min(best, Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y));
  }
  return best;
}

/** Runs a command through a history so do/undo/redo are exercised. */
function run(doc, command) {
  const history = createHistory();
  history.execute(command, doc);
  return history;
}

const pts = (doc, id) => getPoints(resolve(doc, id));

test('moving a vertex changes one point and undo restores it exactly', () => {
  const doc = fresh();
  const before = serialize(doc);
  const history = run(doc, moveVertexCommand(doc, 's-II', 2, { x: 123.456, y: 77.777 }));
  assert.deepEqual(pts(doc, 's-II')[2], { x: 123.46, y: 77.78 });
  history.undo(doc);
  assert.equal(serialize(doc), before);
  history.redo(doc);
  assert.deepEqual(pts(doc, 's-II')[2], { x: 123.46, y: 77.78 });
});

test('numeric entry round-trips exactly through serialise and parse', () => {
  const doc = fresh();
  run(doc, moveVertexCommand(doc, 's-II', 0, { x: 12.34, y: -5.5 }));
  const reparsed = parse(serialize(doc));
  assert.deepEqual(pts(reparsed, 's-II')[0], { x: 12.34, y: -5.5 });
});

test('insert on an edge places the point between the edge ends', () => {
  const doc = fresh();
  // Edge 1 runs from (100,0) to (100,100).
  run(doc, insertVertexCommand(doc, 's-II', 1, { x: 100, y: 50 }));
  assert.deepEqual(pts(doc, 's-II'), [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 50 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ]);
});

test('deleting a vertex keeps at least three points', () => {
  const doc = fresh();
  const history = run(doc, deleteVertexCommand(doc, 's-II', 0));
  assert.equal(pts(doc, 's-II').length, 3);
  assert.throws(() => deleteVertexCommand(doc, 's-II', 0), /at least 3/);
  history.undo(doc);
  assert.equal(pts(doc, 's-II').length, 4);
});

test('moving a whole polygon shifts every point', () => {
  const doc = fresh();
  run(doc, moveElementCommand(doc, 's-II', 10, -5));
  assert.deepEqual(pts(doc, 's-II')[0], { x: 10, y: -5 });
  assert.deepEqual(pts(doc, 's-II')[2], { x: 110, y: 95 });
});

test('moving a path shifts absolute coordinates and keeps relative ones', () => {
  assert.equal(translatePath('M10 10 l5 5 L20 20', 1, 2), 'M11 12l5 5L21 22');
  assert.equal(translatePath('M0 0 H10 V5 Z', 3, 4), 'M3 4H13V9Z');
  const doc = fresh();
  run(doc, moveElementCommand(doc, 's-old', 5, 0));
  assert.match(resolve(doc, 's-old').getAttribute('d'), /^M15 10/);
});

test('splitting a road creates independent left and right road objects', () => {
  const doc = fresh();
  const roads = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
  roads.setAttribute('data-layer', 'roads');
  const road = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  road.setAttribute('id', 'r-1');
  road.setAttribute('data-kind', 'road');
  road.setAttribute('data-id', '1');
  road.setAttribute('d', 'M0,0L10,0L20,0');
  road.setAttribute(
    'data-road-profile',
    '[{"x":0,"y":0,"left":4,"right":4,"confidence":1,"locked":false},{"x":10,"y":0,"left":4,"right":4,"confidence":1,"locked":false},{"x":20,"y":0,"left":4,"right":4,"confidence":1,"locked":false}]',
  );
  road.setAttribute('data-road-edge-curves', '{"left":[null,null],"right":[null,null]}');
  roads.appendChild(road);
  doc.documentElement.appendChild(roads);

  const history = run(doc, splitRoadAtCenterPointCommand(doc, 'r-1', 1));
  assert.equal(resolve(doc, 'r-1').getAttribute('d'), 'M0,0L10,0');
  // The new half gets a new id with a random part; its data-id is still the next number.
  const rightOf = () =>
    [...walkElements(doc.documentElement)].find((n) =>
      /^r-2-[a-z0-9]{8}$/.test(n.getAttribute('id') ?? ''),
    ) ?? null;
  const right = rightOf();
  assert.ok(right);
  assert.equal(right.getAttribute('data-id'), '2');
  assert.equal(right.getAttribute('d'), 'M10,0L20,0');
  assert.notEqual(resolve(doc, 'r-1'), right);

  history.undo(doc);
  assert.equal(resolve(doc, 'r-1').getAttribute('d'), 'M0,0L10,0L20,0');
  assert.equal(rightOf(), null);
});

test('delete element and undo put it back in the same place', () => {
  const doc = fresh();
  const before = serialize(doc);
  const history = run(doc, removeElementCommand(doc, 's-II'));
  assert.equal(resolve(doc, 's-II'), null);
  history.undo(doc);
  assert.equal(serialize(doc), before);
  history.redo(doc);
  assert.equal(resolve(doc, 's-II'), null);
});

test('creating a section gives a new id with a random part, and redo keeps it', () => {
  const doc = fresh();
  const square = [
    { x: 200, y: 200 },
    { x: 300, y: 200 },
    { x: 300, y: 300 },
  ];
  const command = createSectionCommand(doc, { label: 'II', points: square });
  const history = run(doc, command);
  const created = resolve(doc, command.id);
  assert.match(command.id, /^s-II-[a-z0-9]{8}$/);
  assert.ok(created);
  assert.equal(created.getAttribute('data-section'), 'II');
  assert.equal(created.getAttribute('points'), '200,200 300,200 300,300');
  history.undo(doc);
  assert.equal(resolve(doc, command.id), null);
  history.redo(doc);
  assert.ok(resolve(doc, command.id), 'redo gives the same id');
});

test('section needs a label and at least three points', () => {
  const doc = fresh();
  assert.throws(() => createSectionCommand(doc, { label: '  ', points: [] }), /label/);
  assert.throws(
    () => createSectionCommand(doc, { label: 'X', points: [{ x: 0, y: 0 }] }),
    /at least 3/,
  );
});

test('background attributes change through an undoable command', () => {
  const doc = fresh();
  const history = run(
    doc,
    setBackgroundCommand(doc, { 'data-dx': '12.5', 'data-scale': '1.25', 'data-opacity': '0.6' }),
  );
  const bg = resolve(doc, { layer: 'background' });
  assert.equal(bg.getAttribute('data-dx'), '12.5');
  history.undo(doc);
  assert.equal(bg.getAttribute('data-dx'), null);
});

test('a background drag with one merge key undoes in one step back to where it started', () => {
  // Regression: each pointer move was its own undo step, so one Ctrl+Z only
  // took back the last few pixels and long drags fell off the history limit.
  const doc = fresh();
  const history = createHistory();
  history.execute(setBackgroundCommand(doc, { 'data-dx': '0' }), doc);
  const bg = resolve(doc, { layer: 'background' });
  const drag = 'bg-move:bg-1:1';
  for (let i = 1; i <= 150; i += 1) {
    history.execute(
      setAttributesCommand(
        doc,
        { layer: 'background' },
        { 'data-dx': String(i * 2) },
        'Taustakuva',
        drag,
      ),
      doc,
    );
  }
  assert.equal(bg.getAttribute('data-dx'), '300');
  assert.equal(history.undo(doc), true);
  assert.equal(bg.getAttribute('data-dx'), '0');
  assert.equal(history.undo(doc), true);
  assert.equal(bg.getAttribute('data-dx'), null);
});

test('uniqueId skips ids already used anywhere in the document', () => {
  const doc = fresh();
  assert.equal(uniqueId(doc, 's-new'), 's-new');
  assert.equal(uniqueId(doc, 's-II'), 's-II-2');
});

test('pathToPolygon flattens a cubic within the tolerance', () => {
  // Cubic from (0,0) with controls (0,100), (100,100) to (100,0).
  const { points, approximate } = pathToPolygon('M0 0 C0 100 100 100 100 0', 0.5);
  assert.equal(approximate, false);
  assert.deepEqual(points[0], { x: 0, y: 0 });
  assert.deepEqual(points.at(-1), { x: 100, y: 0 });
  assert.ok(points.length >= 4, `expected several points, got ${points.length}`);
  // The true curve midpoint B(0.5) is (50, 75); the polygon passes within the tolerance.
  const nearest = distanceToPolyline({ x: 50, y: 75 }, points);
  assert.ok(nearest <= 0.5 + 1e-9, `midpoint deviation ${nearest}`);
});

test('pathToPolygon flattens a quadratic within the tolerance', () => {
  // Quadratic (0,0) control (50,100) end (100,0): the curve midpoint is (50, 50).
  const { points } = pathToPolygon('M0 0 Q50 100 100 0', 0.25);
  const nearest = distanceToPolyline({ x: 50, y: 50 }, [{ x: 0, y: 0 }, ...points]);
  assert.ok(nearest <= 0.25 + 1e-9, `midpoint deviation ${nearest}`);
  assert.deepEqual(points.at(-1), { x: 100, y: 0 });
});

test('a tighter tolerance gives more points', () => {
  const coarse = pathToPolygon('M0 0 C0 100 100 100 100 0', 5).points.length;
  const fine = pathToPolygon('M0 0 C0 100 100 100 100 0', 0.05).points.length;
  assert.ok(fine > coarse);
});

test('pathToPolygon handles relative commands and reports arcs as approximate', () => {
  const rel = pathToPolygon('m10 10 l20 0 l0 20 z', 0.5).points;
  assert.deepEqual(rel, [
    { x: 10, y: 10 },
    { x: 30, y: 10 },
    { x: 30, y: 30 },
  ]);
  assert.equal(pathToPolygon('M0 0 A10 10 0 0 1 20 0 L20 20 Z', 0.5).approximate, true);
});

test('convert path to polygon keeps the id and attributes, and undo restores the path', () => {
  const doc = fresh();
  const before = serialize(doc);
  const command = convertPathToPolygonCommand(doc, 's-old', 0.5);
  const history = run(doc, command);
  const converted = resolve(doc, 's-old');
  assert.equal(converted.nodeName, 'polygon');
  assert.equal(converted.getAttribute('data-section'), 'old');
  assert.equal(converted.getAttribute('d'), null);
  assert.ok(getPoints(converted).length >= 3);
  history.undo(doc);
  assert.equal(serialize(doc), before);
});

test('a polygon operation on a path is refused', () => {
  const doc = fresh();
  assert.throws(() => moveVertexCommand(doc, 's-old', 0, { x: 0, y: 0 }), /not found|range/);
});

test('moveElementsCommand translates multiple sections as one undoable and mergeable step', () => {
  const doc = fresh();
  const history = createHistory();
  const third = createSectionCommand(doc, {
    label: 'III',
    points: [
      { x: 200, y: 0 },
      { x: 250, y: 0 },
      { x: 250, y: 50 },
    ],
  });
  history.execute(third, doc);
  const ids = ['s-II', third.id];
  history.execute(moveElementsCommand(doc, ids, 10, 20, 'mv:grp'), doc);
  history.execute(moveElementsCommand(doc, ids, 5, -5, 'mv:grp'), doc);
  assert.deepEqual(getPoints(resolve(doc, 's-II'))[0], { x: 15, y: 15 });
  assert.deepEqual(getPoints(resolve(doc, third.id))[0], { x: 215, y: 15 });
  history.undo(doc);
  assert.deepEqual(getPoints(resolve(doc, 's-II'))[0], { x: 0, y: 0 });
  assert.deepEqual(getPoints(resolve(doc, third.id))[0], { x: 200, y: 0 });
});

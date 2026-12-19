import assert from 'node:assert/strict';
import test from 'node:test';

import { parse, serialize } from '../../../../src/shared/svg/index.js';
import {
  defaultCurve,
  getClosedShapePoints,
  parseCurveEdges,
} from '../../../../src/shared/svg/curves.js';
import { setCurveEdgeCommand } from '../../../../src/web/admin/core/editOps.js';

test('a polygon edge can become a cubic path without losing anchors', () => {
  const doc = parse(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">
    <g id="sections" data-layer="sections">
      <polygon id="s-a" data-kind="section" points="0,0 10,0 10,10 0,10"/>
    </g>
  </svg>`);
  const command = setCurveEdgeCommand(
    doc,
    's-a',
    0,
    {
      c1: { x: 3, y: 4 },
      c2: { x: 7, y: 4 },
    },
    'Curve side',
  );

  command.do(doc);
  const path = doc.documentElement.getElementsByTagName('path').item(0);
  assert.equal(path.getAttribute('d'), 'M0,0C3,4 7,4 10,0L10,10L0,10L0,0Z');
  assert.deepEqual(getClosedShapePoints(path), [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ]);
  assert.deepEqual(parseCurveEdges(path, 4)[0], {
    c1: { x: 3, y: 4 },
    c2: { x: 7, y: 4 },
  });

  command.undo(doc);
  const polygon = doc.documentElement.getElementsByTagName('polygon').item(0);
  assert.equal(polygon.getAttribute('points'), '0,0 10,0 10,10 0,10');
  assert.doesNotMatch(serialize(doc), /data-curve-edges/);
});

test('a straight cubic keeps controls at thirds of the edge', () => {
  assert.deepEqual(defaultCurve({ x: 0, y: 0 }, { x: 9, y: 6 }), {
    c1: { x: 3, y: 2 },
    c2: { x: 6, y: 4 },
  });
});

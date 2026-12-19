import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultCurve,
  formatRoadCenterline,
  formatRoadSurfacePath,
  parseRoadEdgeCurves,
  roadBoundaryPoints,
  serializeRoadEdgeCurves,
  serializeRoadProfile,
  variableWidthPolygon,
  parseRoadProfile,
  readRoadCenterlineSegments,
} from '../../src/web/admin/core/roadGeometry.js';

test('road centerline formats a movable polyline', () => {
  assert.equal(
    formatRoadCenterline([
      { x: 0, y: 1 },
      { x: 10.5, y: 20 },
      { x: 30, y: 40 },
    ]),
    'M0,1L10.5,20L30,40',
  );
});

test('variable-width road polygon produces two asymmetric offset edges', () => {
  const points = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
  ];
  const profile = [
    { x: 0, y: 0, left: 2, right: 3, confidence: 0.8, locked: false },
    { x: 10, y: 0, left: 4, right: 5, confidence: 0.8, locked: false },
  ];
  const polygon = variableWidthPolygon(points, profile);
  assert.equal(polygon.length, 4);
  assert.deepEqual(polygon[0], { x: 0, y: 2 });
  assert.deepEqual(polygon[1], { x: 10, y: 4 });
  assert.deepEqual(polygon[2], { x: 10, y: -5 });
  assert.deepEqual(polygon[3], { x: 0, y: -3 });
});

test('road profile round-trips and preserves manual locks', () => {
  const profile = [
    { x: 1.234, y: 5.678, left: 3.456, right: 4.321, confidence: 0.75, locked: true },
  ];
  const raw = serializeRoadProfile(profile);
  const fakeElement = {
    getAttribute(name) {
      return name === 'data-road-profile' ? raw : null;
    },
  };
  const parsed = parseRoadProfile(fakeElement, [{ x: 1, y: 5 }]);
  assert.equal(parsed[0].locked, true);
  assert.equal(parsed[0].left, 3.46);
  assert.equal(parsed[0].confidence, 0.75);
});

test('roadside cubic curves are serialized independently', () => {
  const curves = {
    left: [defaultCurve({ x: 0, y: 2 }, { x: 10, y: 4 })],
    right: [null],
  };
  const raw = serializeRoadEdgeCurves(curves);
  const parsed = parseRoadEdgeCurves(
    { getAttribute: (name) => (name === 'data-road-edge-curves' ? raw : null) },
    1,
  );
  assert.deepEqual(parsed, {
    left: [
      {
        c1: { x: 3.33, y: 2.67 },
        c2: { x: 6.67, y: 3.33 },
      },
    ],
    right: [null],
  });
});

test('road surface path traverses curved left and right sides independently', () => {
  const points = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
  ];
  const profile = [
    { x: 0, y: 0, left: 2, right: 3 },
    { x: 10, y: 0, left: 2, right: 3 },
  ];
  const boundaries = roadBoundaryPoints(points, profile);
  const path = formatRoadSurfacePath(boundaries, {
    left: [
      {
        c1: { x: 3, y: 5 },
        c2: { x: 7, y: 5 },
      },
    ],
    right: [null],
  });
  assert.match(path, /^M0,2C3,5 7,5 10,2L10,-3L0,-3Z$/);
});
test('legacy quadratic road centerlines are converted to cubic segments', () => {
  const segments = readRoadCenterlineSegments('M0,0Q5,10 10,0');
  assert.equal(segments.length, 1);
  assert.deepEqual(segments[0].start, { x: 0, y: 0 });
  assert.deepEqual(segments[0].end, { x: 10, y: 0 });
  assert.ok(Math.abs(segments[0].cubic.c1.x - 10 / 3) < 1e-10);
  assert.ok(Math.abs(segments[0].cubic.c1.y - 20 / 3) < 1e-10);
  assert.ok(Math.abs(segments[0].cubic.c2.x - 20 / 3) < 1e-10);
  assert.ok(Math.abs(segments[0].cubic.c2.y - 20 / 3) < 1e-10);
});

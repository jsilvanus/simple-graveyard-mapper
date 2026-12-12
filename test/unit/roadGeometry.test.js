import test from 'node:test';
import assert from 'node:assert/strict';
import {
  serializeRoadProfile,
  variableWidthPolygon,
  parseRoadProfile,
} from '../../src/web/admin/core/roadGeometry.js';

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

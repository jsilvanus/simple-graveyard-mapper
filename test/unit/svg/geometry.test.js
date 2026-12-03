import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bbox,
  centreLine,
  estimatePlace,
  findOverlaps,
  index,
  pairRows,
  parse,
  pathBounds,
  pointInPolygon,
  polygonsOverlap,
  slicePolygon,
  splitPolygon,
} from '../../../src/shared/svg/index.js';

const close = (actual, expected, eps = 1e-6) => {
  assert.ok(Math.abs(actual - expected) < eps, `expected ${actual} to be ${expected}`);
};

// A horizontal row: start edge 0 (bottom edge midpoint is at y=0 -> mid (20,0)),
// end edge 2 (top edge, mid (20,10)). Centre line runs vertically at x=20.
const ROW_POINTS = [
  { x: 0, y: 0 },
  { x: 40, y: 0 },
  { x: 40, y: 10 },
  { x: 0, y: 10 },
];
const row = (over = {}) => ({
  section: 'A',
  line: 1,
  side: 'single',
  points: ROW_POINTS,
  start: 0,
  end: 2,
  count: 5,
  midline: null,
  placeFrom: null,
  placeTo: null,
  ...over,
});

test('estimatePlace: n = 1 puts the point at t = 0.5 on the centre line', () => {
  const r = estimatePlace(row({ count: 1 }), 1);
  assert.equal(r.kind, 'estimated');
  close(r.point.x, 20);
  close(r.point.y, 5);
});

test('estimatePlace: first and last places sit on the start and end midpoints', () => {
  const first = estimatePlace(row(), 1);
  const last = estimatePlace(row(), 5);
  close(first.point.x, 20);
  close(first.point.y, 0);
  close(last.point.x, 20);
  close(last.point.y, 10);
});

test('estimatePlace: a middle place interpolates linearly', () => {
  const r = estimatePlace(row(), 3);
  close(r.point.y, 5);
});

test('estimatePlace: out of range gives no point with reason out_of_range', () => {
  for (const p of [0, -1, 6]) {
    const r = estimatePlace(row(), p);
    assert.equal(r.point, null);
    assert.equal(r.kind, null);
    assert.equal(r.reason, 'out_of_range');
  }
});

test('estimatePlace: reversed start and end runs the other way', () => {
  const r = estimatePlace(row({ start: 2, end: 0 }), 1);
  close(r.point.y, 10);
  const last = estimatePlace(row({ start: 2, end: 0 }), 5);
  close(last.point.y, 0);
});

test('estimatePlace: a manual point for the same place always wins', () => {
  const manualPoints = [{ section: 'A', line: 1, place: 3, slot: null, x: 99, y: 77 }];
  const r = estimatePlace(row(), 3, { manualPoints });
  assert.equal(r.kind, 'manual');
  assert.deepEqual(r.point, { x: 99, y: 77 });
  const other = estimatePlace(row(), 2, { manualPoints });
  assert.equal(other.kind, 'estimated');
});

test('estimatePlace: a manual point wins even outside the count; depths share one position', () => {
  const manualPoints = [{ section: 'A', line: 1, place: 2, slot: 'a', x: 1, y: 1 }];
  // Slot b (lower depth) of the same place gets the same point as slot a.
  assert.deepEqual(estimatePlace(row(), 2, { manualPoints }).point, { x: 1, y: 1 });
  const outside = estimatePlace(row(), 9, {
    manualPoints: [{ section: 'A', line: 1, place: 9, slot: null, x: 5, y: 5 }],
  });
  assert.equal(outside.kind, 'manual');
});

test('estimatePlace: no count means no estimated point', () => {
  const r = estimatePlace(row({ count: null }), 1);
  assert.equal(r.point, null);
  assert.equal(r.reason, 'no_count');
});

test('estimatePlace: split pair without place ranges uses the midline and side a count', () => {
  const pair = {
    pair: true,
    section: 'A',
    line: 1,
    a: row({
      side: 'a',
      count: 4,
      midline: [
        { x: 0, y: 5 },
        { x: 40, y: 5 },
      ],
    }),
    b: row({
      side: 'b',
      count: 9,
      midline: [
        { x: 0, y: 5 },
        { x: 40, y: 5 },
      ],
    }),
  };
  const first = estimatePlace(pair, 1);
  const last = estimatePlace(pair, 4);
  close(first.point.x, 0);
  close(last.point.x, 40);
  assert.equal(estimatePlace(pair, 5).reason, 'out_of_range');
});

test('estimatePlace: split pair falls back to side b count when side a has none', () => {
  const pair = {
    pair: true,
    section: 'A',
    line: 1,
    a: row({
      side: 'a',
      count: null,
      midline: [
        { x: 0, y: 5 },
        { x: 40, y: 5 },
      ],
    }),
    b: row({ side: 'b', count: 3, midline: null }),
  };
  const r = estimatePlace(pair, 3);
  close(r.point.x, 40);
});

test('estimatePlace: split pair with no midline or no count gives no point', () => {
  const noMidline = { pair: true, section: 'A', line: 1, a: row({ side: 'a', count: 3 }), b: null };
  assert.equal(estimatePlace(noMidline, 1).reason, 'no_midline');
  const noCount = {
    pair: true,
    section: 'A',
    line: 1,
    a: row({
      side: 'a',
      count: null,
      midline: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
    }),
    b: null,
  };
  assert.equal(estimatePlace(noCount, 1).point, null);
});

test('estimatePlace: a split pair with place ranges uses the child whose range holds the place', () => {
  const pair = {
    pair: true,
    section: 'A',
    line: 1,
    a: row({ side: 'a', count: null, placeFrom: 1, placeTo: 3, points: ROW_POINTS }),
    b: row({
      side: 'b',
      count: null,
      placeFrom: 4,
      placeTo: 6,
      points: ROW_POINTS.map((p) => ({ x: p.x, y: p.y + 20 })),
      start: 0,
      end: 2,
    }),
  };
  const inB = estimatePlace(pair, 4);
  close(inB.point.y, 20);
  const outside = estimatePlace(pair, 7);
  assert.equal(outside.reason, 'out_of_range');
});

test('estimatePlace: a missing row or a non-integer place is handled', () => {
  assert.equal(estimatePlace(null, 1).reason, 'no_row');
  assert.equal(estimatePlace(row(), 1.5).reason, 'out_of_range');
});

test('centreLine joins the midpoints of the start and end edges', () => {
  const line = centreLine(ROW_POINTS, 0, 2);
  assert.deepEqual(line.a, { x: 20, y: 0 });
  assert.deepEqual(line.b, { x: 20, y: 10 });
  assert.equal(centreLine(ROW_POINTS, 0, 9), null);
});

test('pointInPolygon: inside, outside and on the same row of a concave shape', () => {
  const square = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  assert.equal(pointInPolygon({ x: 5, y: 5 }, square), true);
  assert.equal(pointInPolygon({ x: 15, y: 5 }, square), false);
  const notch = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 5, y: 5 },
    { x: 0, y: 10 },
  ];
  // (1, 8) is clearly inside; (2, 8) would sit on the notch edge x + y = 10
  assert.equal(pointInPolygon({ x: 1, y: 8 }, notch), true);
  assert.equal(pointInPolygon({ x: 5, y: 9 }, notch), false);
});

test('bbox returns the extent of a point list, or null for none', () => {
  assert.deepEqual(
    bbox([
      { x: 1, y: 5 },
      { x: -2, y: 3 },
      { x: 4, y: 0 },
    ]),
    {
      minX: -2,
      minY: 0,
      maxX: 4,
      maxY: 5,
    },
  );
  assert.equal(bbox([]), null);
});

test('splitPolygon on a rectangle cuts it lengthwise into two halves', () => {
  const rect = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 2 },
    { x: 0, y: 2 },
  ];
  const { a, b, midline } = splitPolygon(rect);
  assert.deepEqual(midline, [
    { x: 0, y: 1 },
    { x: 10, y: 1 },
  ]);
  assert.equal(a.length, 4);
  assert.equal(b.length, 4);
  const area = (poly) => {
    let s = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      s += p.x * q.y - q.x * p.y;
    }
    return Math.abs(s) / 2;
  };
  close(area(a), 10);
  close(area(b), 10);
});

test('splitPolygon on a slightly rotated quad gives two halves of equal area and a long midline', () => {
  const angle = (10 * Math.PI) / 180;
  const rotate = ({ x, y }) => ({
    x: x * Math.cos(angle) - y * Math.sin(angle) + 3,
    y: x * Math.sin(angle) + y * Math.cos(angle) + 7,
  });
  const quad = [
    { x: 0, y: 0 },
    { x: 20, y: 0 },
    { x: 20, y: 4 },
    { x: 0, y: 4 },
  ].map(rotate);
  const { a, b, midline } = splitPolygon(quad);
  const length = Math.hypot(midline[1].x - midline[0].x, midline[1].y - midline[0].y);
  close(length, 20, 1e-6);
  const dirAngle = Math.atan2(midline[1].y - midline[0].y, midline[1].x - midline[0].x);
  close(Math.abs(Math.sin(dirAngle - angle)), 0, 1e-6);
  const area = (poly) => {
    let s = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      s += p.x * q.y - q.x * p.y;
    }
    return Math.abs(s) / 2;
  };
  close(area(a), 40, 1e-6);
  close(area(b), 40, 1e-6);
});

test('splitPolygon refuses fewer than 3 points', () => {
  assert.throws(
    () =>
      splitPolygon([
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ]),
    TypeError,
  );
});

test('pathBounds handles absolute, relative and curve commands', () => {
  assert.deepEqual(pathBounds('M10 10 L30 10 L30 20 Z'), {
    minX: 10,
    minY: 10,
    maxX: 30,
    maxY: 20,
    approximate: false,
  });
  // relative: m10 10 then l20 0 v20 -> same box as above
  const rel = pathBounds('m10 10 l20 0 v20 z');
  assert.equal(rel.maxX, 30);
  assert.equal(rel.maxY, 30);
  // curves are bounded by their control points
  const curve = pathBounds('M0 0 C 0 50 100 50 100 0');
  assert.equal(curve.maxY, 50);
  assert.equal(curve.maxX, 100);
  // arcs use end points and are flagged approximate
  assert.equal(pathBounds('M0 0 A 5 5 0 0 1 10 0').approximate, true);
  assert.equal(pathBounds(''), null);
});

test('pathBounds handles smooth and compact arc forms', () => {
  const smooth = pathBounds('M0 0 C 0 10 10 10 10 0 S 20 -10 20 0');
  // control points bound the curve, so the S control point at y = -10 sets minY
  assert.equal(smooth.minY, -10);
  const compact = pathBounds('M0 0 a5 5 0 1 0 10 0');
  assert.equal(compact.maxX, 10);
});

test('index exposes line rows that estimatePlace can use', () => {
  const doc = parse(`<svg xmlns="http://www.w3.org/2000/svg" data-sigma-schema="1">
    <g data-layer="lines">
      <polygon id="l-a" data-kind="line" data-section="A" data-line="1" data-side="a" data-start="0" data-end="2" data-grave-count="3" data-midline="0,5 40,5" points="0,0 40,0 40,5 0,5"/>
      <polygon id="l-b" data-kind="line" data-section="A" data-line="1" data-side="b" data-start="0" data-end="2" data-midline="0,5 40,5" points="0,5 40,5 40,10 0,10"/>
    </g>
  </svg>`);
  const { lines } = index(doc);
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0].midline, [
    { x: 0, y: 5 },
    { x: 40, y: 5 },
  ]);
  assert.equal(lines[1].count, null);
  const pair = pairRows(lines, 'A', 1);
  assert.equal(pair.pair, true);
  assert.equal(estimatePlace(pair, 2).kind, 'estimated');
  assert.equal(pairRows(lines, 'Z', 1), null);
});

test('slicePolygon divides a rectangle into N equal-width strips', () => {
  const strips = slicePolygon(
    [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 12 },
      { x: 0, y: 12 },
    ],
    3,
  );
  assert.equal(strips.length, 3);
  const ys = strips.map((s) => bbox(s));
  close(ys[0].minY, 0);
  close(ys[0].maxY, 4);
  close(ys[1].minY, 4);
  close(ys[1].maxY, 8);
  close(ys[2].minY, 8);
  close(ys[2].maxY, 12);
});

test('polygonsOverlap & findOverlaps detect true overlaps but ignore shared edges', () => {
  const a = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  const touching = [
    { x: 10, y: 0 },
    { x: 20, y: 0 },
    { x: 20, y: 10 },
    { x: 10, y: 10 },
  ];
  const overlapping = [
    { x: 8, y: 2 },
    { x: 18, y: 2 },
    { x: 18, y: 12 },
    { x: 8, y: 12 },
  ];
  assert.equal(polygonsOverlap(a, touching), false);
  assert.equal(polygonsOverlap(a, overlapping), true);

  const doc = parse(`<svg xmlns="http://www.w3.org/2000/svg" data-sigma-schema="1">
    <g data-layer="sections">
      <polygon id="s-A" data-kind="section" data-section="A" points="0,0 10,0 10,10 0,10"/>
      <polygon id="s-B" data-kind="section" data-section="B" points="8,2 18,2 18,12 8,12"/>
    </g>
    <g data-layer="lines">
      <polygon id="l-A-1-single" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="0" data-end="2" points="1,1 5,1 5,3 1,3"/>
    </g>
  </svg>`);
  const overlaps = findOverlaps(doc);
  assert.equal(overlaps.sectionOverlaps.length, 1);
  assert.equal(overlaps.lineOverlaps.length, 0);
});

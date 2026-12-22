import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, validate } from '../../../src/shared/svg/index.js';
import { repairDocument } from '../../../src/shared/svg/repair.js';
import {
  chooseRowEnds,
  oppositeEdge,
  resolveRowEnds,
  sideMidpoint,
} from '../../../src/shared/svg/rowEnds.js';
import { centreLine } from '../../../src/shared/svg/geometry.js';
import {
  getGraveLayout,
  loadGraveWidthsFromRow,
  moveGraveDivider,
} from '../../../src/web/admin/core/graveOps.js';
import { fitGraveRow } from '../../../src/web/admin/core/graveRectDetect.js';

const P = (text) =>
  text
    .trim()
    .split(/\s+/)
    .map((t) => {
      const [x, y] = t.split(',');
      return { x: Number(x), y: Number(y) };
    });
const row = (points, data = {}) => ({
  getAttribute: (name) =>
    name === 'points' ? points.map((p) => `${p.x},${p.y}`).join(' ') : (data[name] ?? null),
});
const R = '0,0 10,0 10,1 0,1';
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const centres = (layout) =>
  layout.graves.map((g) => ({
    x: g.points.reduce((s, p) => s + p.x, 0) / g.points.length,
    y: g.points.reduce((s, p) => s + p.y, 0) / g.points.length,
  }));

function repairedEnds(points, data) {
  const pts = points.map((p) => `${p.x},${p.y}`).join(' ');
  const attrs = Object.entries(data)
    .map(([k, v]) => `${k}="${v}"`)
    .join(' ');
  const doc = parse(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1"><g data-layer="lines" data-name="Lines"><polygon id="l-1-1-single" data-kind="line" data-section="1" data-line="1" data-side="single" ${attrs} points="${pts}"/></g></svg>`,
  );
  repairDocument(doc);
  const el = doc.getElementsByTagName('polygon')[0];
  return { doc, start: el.getAttribute('data-start'), end: el.getAttribute('data-end'), el };
}

// T1: the corner moved to (10.25, 1), stored 3/1, ten graves
test('T1 stored ends keep the graves on the short ends when a corner moves', () => {
  const pts = P('0,0 10,0 10.25,1 0,1');
  const layout = getGraveLayout(row(pts, { 'data-start': '3', 'data-end': '1' }), 10, []);
  const g = layout.graves;
  const near = (poly, want) =>
    poly.forEach((p, i) => {
      close(p.x, want[i][0], 1e-3);
      close(p.y, want[i][1], 1e-3);
    });
  near(g[0].points, [
    [0, 1],
    [0, 0],
    [1, 0],
    [1.025, 1],
  ]);
  near(g[4].points, [
    [4.1, 1],
    [4, 0],
    [5, 0],
    [5.125, 1],
  ]);
  near(g[9].points, [
    [9.225, 1],
    [9, 0],
    [10, 0],
    [10.25, 1],
  ]);
});

// T2: stored 1/3, corner 2 moved across the row in 0.01 steps: centres move at most half a step
test('T2 graves move at most half the corner step while the ends stay', () => {
  let previous = null;
  for (let step = -50; step <= 50; step++) {
    const dx = step / 100;
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10 + dx, y: 1 },
      { x: 0, y: 1 },
    ];
    const layout = getGraveLayout(row(pts, { 'data-start': '1', 'data-end': '3' }), 10, []);
    assert.equal(layout.graves.length, 10);
    const c = centres(layout);
    if (previous) {
      c.forEach((p, i) => {
        const moved = Math.hypot(p.x - previous[i].x, p.y - previous[i].y);
        assert.ok(moved <= 0.5 * 0.01 + 1e-9, `grave ${i} moved ${moved} at step ${step}`);
      });
    }
    previous = c;
  }
});

// T4–T9: the ends chosen when a row is drawn
test('T4 a four-point row keeps its lower-index pair', () => {
  assert.deepEqual(chooseRowEnds(P('0,0 10,0 10.25,1 0,1')), { start: 1, end: 3 });
});
test('T5 a tall four-point row takes the short horizontal ends', () => {
  assert.deepEqual(chooseRowEnds(P('0,0 1,0 1,10 0,10')), { start: 0, end: 2 });
});
test('T6 a nearly duplicate point does not decide the ends', () => {
  assert.deepEqual(chooseRowEnds(P('0,0 10,0 10,1 9.99,1 0,1')), { start: 4, end: 1 });
});
test('T7 a tiny closing edge does not decide the ends', () => {
  assert.deepEqual(chooseRowEnds(P('0,0 10,0 10,1 0,1 0,0.99')), { start: 4, end: 1 });
});
test('T8 a point at the middle of a long side does not decide the ends', () => {
  assert.deepEqual(chooseRowEnds(P('0,0 5,0 10,0 10,1 0,1')), { start: 4, end: 2 });
});
test('T9 a chamfered corner does not decide the ends', () => {
  assert.deepEqual(chooseRowEnds(P('0,0 9.8,0 10,0.2 10,1 0,1')), { start: 4, end: 2 });
});

// T11: a row with two equal points stored across: each grave is 1 x 1
test('T11 a row with a duplicate point and ends 4/1 has ten 1 x 1 graves', () => {
  const pts = P('0,0 10,0 10,1 10,1 0,1');
  const layout = getGraveLayout(row(pts, { 'data-start': '4', 'data-end': '1' }), 10, []);
  assert.equal(layout.graves.length, 10);
  const first = layout.graves[0].points;
  assert.ok(first.every((p) => p.x <= 1 + 1e-9));
});

// T13: the number button on each edge of R
test('T13 the number button starts the graves on the clicked edge, the opposite edge ends them', () => {
  const pts = P(R);
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => oppositeEdge(pts, i)),
    [2, 3, 0, 1],
  );
  for (const edge of [0, 1, 2, 3]) {
    const opposite = oppositeEdge(pts, edge);
    const layout = getGraveLayout(
      row(pts, { 'data-start': String(edge), 'data-end': String(opposite) }),
      10,
      [],
    );
    const first = layout.graves[0].points;
    const a = pts[edge];
    const b = pts[(edge + 1) % 4];
    const touches = first.some(
      (p) => Math.hypot(p.x - a.x, p.y - a.y) < 1e-6 || Math.hypot(p.x - b.x, p.y - b.y) < 1e-6,
    );
    assert.ok(touches, `grave 1 touches edge ${edge}`);
  }
});

// T12: non-parallel sides with no stored ends use the shape: edges 0 and 2
test('T12 a quadrilateral with no stored ends uses the shape', () => {
  assert.deepEqual(resolveRowEnds(P('0,0 0,2 24,4 24.5,0'), null, null).source, 'geometry');
  assert.deepEqual(chooseRowEnds(P('0,0 0,2 24,4 24.5,0')), { start: 0, end: 2 });
});

// T16–T20: repair
test('T16 repairing a row without ends, with 1/1, or with 0/1 gives 3/1', () => {
  for (const data of [
    {},
    { 'data-start': '1', 'data-end': '1' },
    { 'data-start': '0', 'data-end': '1' },
  ]) {
    const r = repairedEnds(P(R), data);
    assert.equal(`${r.start}/${r.end}`, '3/1');
    const again = repairedEnds(P(R), { 'data-start': r.start, 'data-end': r.end });
    assert.equal(`${again.start}/${again.end}`, '3/1');
  }
});
test('T17 a row saved with 0/2 and entry/headstone equal is corrected once', () => {
  const data = {
    'data-start': '0',
    'data-end': '2',
    'data-entry-edge': '0',
    'data-headstone-edge': '2',
  };
  const r = repairedEnds(P(R), data);
  assert.equal(`${r.start}/${r.end}`, '3/1');
  assert.equal(r.el.getAttribute('data-ends'), 'shape');
  assert.equal(r.el.getAttribute('data-entry-edge'), '0');
  assert.equal(r.el.getAttribute('data-headstone-edge'), '2');
  repairDocument(r.doc);
  assert.equal(r.el.getAttribute('data-start'), '3');
});
test('T18 rows that were chosen with a button, or do not match, are untouched', () => {
  const base = {
    'data-start': '0',
    'data-end': '2',
    'data-entry-edge': '0',
    'data-headstone-edge': '2',
  };
  assert.equal(repairedEnds(P(R), { ...base, 'data-ends': 'manual' }).start, '0');
  assert.equal(repairedEnds(P(R), { ...base, 'data-start': '2', 'data-end': '0' }).start, '2');
  assert.equal(repairedEnds(P(R), { ...base, 'data-entry-edge': '1' }).start, '0');
});
test('T19 a tall four-point row saved across its sides is not changed', () => {
  const r = repairedEnds(P('0,0 10,0 10,6 0,6'), {
    'data-start': '0',
    'data-end': '2',
    'data-entry-edge': '0',
    'data-headstone-edge': '2',
  });
  assert.equal(`${r.start}/${r.end}`, '0/2');
});
test('T20 a row with 2/1 entry 2 headstone 1 on T6 points gets 4/1', () => {
  const r = repairedEnds(P('0,0 10,0 10,1 9.99,1 0,1'), {
    'data-start': '2',
    'data-end': '1',
    'data-entry-edge': '2',
    'data-headstone-edge': '1',
  });
  assert.equal(`${r.start}/${r.end}`, '4/1');
});
test('T33 a five-point row with unusable ends is repaired to 4/2 and validates', () => {
  for (const data of [
    { 'data-start': '0', 'data-end': '0' },
    { 'data-start': '1', 'data-end': '7' },
    {},
  ]) {
    const r = repairedEnds(P('0,0 5,0 10,0 10,1 0,1'), data);
    assert.equal(`${r.start}/${r.end}`, '4/2');
    assert.equal(validate(r.doc).errors.filter((e) => e.rule === 5).length, 0);
  }
});

// T26–T29: merged halves, six points, four sides
test('T26 the merged halves of R get 2/0 and ten graves of 1 by 1', () => {
  const pts = P('10,0.5 10,1 0,1 0,0.5 0,0 10,0');
  assert.deepEqual(chooseRowEnds(pts), { start: 2, end: 0 });
  const layout = getGraveLayout(row(pts, { 'data-start': '2', 'data-end': '0' }), 10, []);
  assert.equal(layout.graves.length, 10);
});
test('T27 a six-point row stored 1/4 is repaired to 2/0', () => {
  const r = repairedEnds(P('10,0.5 10,1 0,1 0,0.5 0,0 10,0'), {
    'data-start': '1',
    'data-end': '4',
    'data-entry-edge': '1',
    'data-headstone-edge': '4',
  });
  assert.equal(`${r.start}/${r.end}`, '2/0');
});
test('T28 the same at height 6 is repaired to 2/0', () => {
  const r = repairedEnds(P('10,3 10,6 0,6 0,3 0,0 10,0'), {
    'data-start': '1',
    'data-end': '4',
    'data-entry-edge': '1',
    'data-headstone-edge': '4',
  });
  assert.equal(`${r.start}/${r.end}`, '2/0');
});
test('T29 a six-point row stored 0/3 across its sides is repaired to 4/1', () => {
  const r = repairedEnds(P('0,0 0,10 3,10 6,10 6,0 3,0'), {
    'data-start': '0',
    'data-end': '3',
    'data-entry-edge': '0',
    'data-headstone-edge': '3',
  });
  assert.equal(`${r.start}/${r.end}`, '4/1');
  const mid = sideMidpoint(P('0,0 0,10 3,10 6,10 6,0 3,0'), 4);
  close(mid.x, 3, 1e-9);
  close(mid.y, 0, 1e-9);
});
test('T32 centreLine for the merged halves with 2/0 runs along the row', () => {
  const line = centreLine(P('10,0.5 10,1 0,1 0,0.5 0,0 10,0'), 2, 0);
  close(line.a.x, 0);
  close(line.a.y, 0.5);
  close(line.b.x, 10);
  close(line.b.y, 0.5);
});

// T21–T25: widths and detection
test('T21 twenty widths of 0.05 are read as shares and give twenty-one even graves', () => {
  const widths = loadGraveWidthsFromRow(
    row([], { 'data-grave-widths': Array(20).fill('0.0500').join(',') }),
    21,
  );
  assert.equal(widths.length, 21);
  const layout = getGraveLayout(row(P('0,0 20,0 20,1 0,1'), {}), 21, widths);
  const thickness = layout.graves.map(
    (g) => Math.max(...g.points.map((p) => p.x)) - Math.min(...g.points.map((p) => p.x)),
  );
  for (const t of thickness) close(t, 20 / 21, 1e-6);
});
test('T22 dragging a divider between two small widths keeps both positive', () => {
  const next = moveGraveDivider([0.05, 0.05], 0, 0.0);
  assert.ok(next[0] > 0 && next[1] > 0);
  close(next[0] + next[1], 0.1, 1e-12);
});
test('T23 a moved divider keeps the sum of the pair', () => {
  const next = moveGraveDivider([1, 2, 3], 1, 4.2);
  close(next[1] + next[2], 5, 1e-12);
});
test('T25 a strong false line does not produce a thin grave', () => {
  const length = 20;
  const count = 5;
  const { lines } = fitGraveRow(
    [
      { x: 4, strength: 1 },
      { x: 4 + 0.3 * 4, strength: 1 },
    ],
    length,
    count,
  );
  const edges = [0, ...lines, length];
  for (let i = 0; i < count; i++)
    assert.ok(edges[i + 1] - edges[i] >= 0.5 * (length / count) - 1e-9);
});

// T15: entry and headstone do not change the layout
test('T15 entry and headstone edges never change the grave layout', () => {
  const pts = P(R);
  const reference = getGraveLayout(row(pts, { 'data-start': '3', 'data-end': '1' }), 10, []);
  for (const entry of [0, 1, 2, 3]) {
    for (const headstone of [0, 1, 2, 3]) {
      const layout = getGraveLayout(
        row(pts, {
          'data-start': '3',
          'data-end': '1',
          'data-entry-edge': String(entry),
          'data-headstone-edge': String(headstone),
        }),
        10,
        [],
      );
      assert.deepEqual(
        layout.graves.map((g) => g.points),
        reference.graves.map((g) => g.points),
      );
    }
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../../src/shared/svg/index.js';
import { repairDocument } from '../../../src/shared/svg/repair.js';
import { chooseRowEnds, rowAxis } from '../../../src/shared/svg/rowEnds.js';
import { getGraveLayout } from '../../../src/web/admin/core/graveOps.js';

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
const centres = (layout) =>
  layout.graves.map((g) => ({
    x: g.points.reduce((s, p) => s + p.x, 0) / g.points.length,
    y: g.points.reduce((s, p) => s + p.y, 0) / g.points.length,
  }));
const rotate = (points, degrees) => {
  const a = (degrees * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return points.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }));
};

function repairRow(points, data) {
  const pts = points.map((p) => `${p.x},${p.y}`).join(' ');
  const attrs = Object.entries(data)
    .map(([k, v]) => `${k}="${v}"`)
    .join(' ');
  const doc = parse(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1"><g data-layer="lines" data-name="Lines"><polygon id="l-1-1-single" data-kind="line" data-section="1" data-line="1" data-side="single" ${attrs} points="${pts}"/></g></svg>`,
  );
  repairDocument(doc);
  const el = doc.getElementsByTagName('polygon')[0];
  return { start: el.getAttribute('data-start'), end: el.getAttribute('data-end') };
}

const T6 = P('0,0 10,0 10,1 9.99,1 0,1');
const T28 = P('10,3 10,6 0,6 0,3 0,0 10,0');

// T3: T2 (corner moved along the row in 0.01 steps) for several lengths, rotations,
// point orders, corners and both orientations. Each step may move the centres by at
// most half the corner step.
test('T3 moving any corner a little moves the graves at most half as far', () => {
  const step = 0.01;
  const shapes = [];
  for (const L of [10, 20, 40]) {
    shapes.push(P(`0,0 ${L},0 ${L},1 0,${1}`));
    shapes.push(P(`0,0 1,0 1,${L} 0,${L}`));
  }
  let checks = 0;
  for (const base of shapes) {
    for (const degrees of [0, 30, 75]) {
      for (const order of [false, true]) {
        const rotated = rotate(order ? [...base].reverse() : base, degrees);
        const ends = chooseRowEnds(rotated);
        const axis = rowAxis(rotated);
        for (let corner = 0; corner < 4; corner++) {
          let previous = null;
          for (let k = -50; k <= 50; k++) {
            const moved = rotated.map((p, i) =>
              i === corner ? { x: p.x + k * step * axis.x, y: p.y + k * step * axis.y } : p,
            );
            const layout = getGraveLayout(
              row(moved, { 'data-start': String(ends.start), 'data-end': String(ends.end) }),
              10,
              [],
            );
            assert.equal(layout.graves.length, 10);
            const now = centres(layout);
            if (previous) {
              now.forEach((c, i) => {
                const d = Math.hypot(c.x - previous[i].x, c.y - previous[i].y);
                assert.ok(d <= 0.5 * step + 1e-9, `centre ${i} moved ${d} at step ${k}`);
              });
              checks++;
            }
            previous = now;
          }
        }
      }
    }
  }
  assert.ok(checks > 0);
});

// T10: T6 rotated; the chosen pair depends on the rotation and not on the point order
test('T10 the ends of T6 follow the rotation: 4/1 for 30, 75 and 90 degrees, 1/4 for 135, 180 and 250', () => {
  const expected = { 30: '4/1', 75: '4/1', 90: '4/1', 135: '1/4', 180: '1/4', 250: '1/4' };
  for (const [degrees, want] of Object.entries(expected)) {
    const e = chooseRowEnds(rotate(T6, Number(degrees)));
    assert.equal(`${e.start}/${e.end}`, want, `rotated ${degrees}`);
  }
});

// T14: a corner moved a little more (to y = 1.2) keeps the direction and the grave count
test('T14 a corner moved to y 1.2 keeps the direction and gives ten graves near the unmoved layout', () => {
  const data = { 'data-start': '3', 'data-end': '1' };
  const moved = getGraveLayout(row(P('0,0 10,0 10.25,1.2 0,1'), data), 10, []);
  const reference = getGraveLayout(row(P('0,0 10,0 10.25,1 0,1'), data), 10, []);
  assert.equal(moved.graves.length, 10);
  const a = centres(moved);
  const b = centres(reference);
  // Same direction: the first grave is at the start side (x near 0), the last at x near 10.
  assert.ok(a[0].x < 1 && a[9].x > 9, 'graves run from the start to the end');
  a.forEach((c, i) => assert.ok(Math.hypot(c.x - b[i].x, c.y - b[i].y) <= 0.15, `grave ${i + 1}`));
});

// T30: rows the user chose, or whose ends are not the earlier error, are left alone
test('T30 a row with manual ends, or with ends 4/1 and no entry or headstone, is untouched', () => {
  const manual = repairRow(T28, {
    'data-start': '1',
    'data-end': '4',
    'data-ends': 'manual',
    'data-entry-edge': '1',
    'data-headstone-edge': '4',
  });
  assert.equal(`${manual.start}/${manual.end}`, '1/4');
  const pair = repairRow(T28, { 'data-start': '4', 'data-end': '1' });
  assert.equal(`${pair.start}/${pair.end}`, '4/1');
});

// T31: moving one corner of T28 along x in 0.02 steps turns the axis only a little
test('T31 moving a corner of T28 turns the axis at most 0.2 degrees per step', () => {
  const limit = (0.2 * Math.PI) / 180;
  let previous = null;
  for (let k = 0; k <= 100; k++) {
    const points = T28.map((p, i) => (i === 0 ? { x: 10 + k * 0.02, y: p.y } : p));
    const layout = getGraveLayout(row(points, { 'data-start': '2', 'data-end': '0' }), 3, []);
    const angle = Math.atan2(layout.axis.y, layout.axis.x);
    if (previous !== null) {
      let turn = Math.abs(angle - previous);
      turn = Math.min(turn, 2 * Math.PI - turn);
      assert.ok(
        turn <= limit + 1e-9,
        `step ${k} turns ${((turn * 180) / Math.PI).toFixed(3)} degrees`,
      );
    }
    previous = angle;
  }
});

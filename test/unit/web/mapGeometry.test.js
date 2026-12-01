import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clampView,
  findTargets,
  initialLayers,
  MAX_ZOOM,
  MIN_ZOOM,
  normalizeHighlight,
  parseViewBox,
  viewForBox,
  zoomedAt,
} from '../../../src/web/shared/mapView.js';

describe('parseViewBox', () => {
  it('reads four numbers, with spaces or commas', () => {
    assert.deepEqual(parseViewBox('0 0 200 120'), { x: 0, y: 0, w: 200, h: 120 });
    assert.deepEqual(parseViewBox('-10,5,300,150'), { x: -10, y: 5, w: 300, h: 150 });
  });

  it('falls back to a square for anything else', () => {
    assert.deepEqual(parseViewBox(null), { x: 0, y: 0, w: 1000, h: 1000 });
    assert.deepEqual(parseViewBox('0 0 0 10'), { x: 0, y: 0, w: 1000, h: 1000 });
    assert.deepEqual(parseViewBox('a b c d'), { x: 0, y: 0, w: 1000, h: 1000 });
  });
});

describe('clampView', () => {
  const base = { x: 0, y: 0, w: 200, h: 100 };

  it('keeps the zoom between 10 % and 4000 % of the full map', () => {
    const tooFar = clampView({ x: 0, y: 0, w: 200 * 100, h: 100 * 100 }, base);
    assert.equal(tooFar.w, base.w / MIN_ZOOM);
    const tooClose = clampView({ x: 0, y: 0, w: 0.001, h: 0.001 }, base);
    assert.equal(tooClose.w, base.w / MAX_ZOOM);
  });

  it('keeps the map aspect ratio and the centre', () => {
    const view = clampView({ x: 10, y: 10, w: 100, h: 40 }, base);
    assert.equal(view.w, 100);
    assert.equal(view.h, 50);
    assert.equal(view.x + view.w / 2, 60);
  });
});

describe('zoomedAt', () => {
  it('keeps the point under the cursor fixed', () => {
    const view = { x: 0, y: 0, w: 200, h: 100 };
    const zoomed = zoomedAt(view, 2, 50, 25);
    assert.equal(zoomed.w, 100);
    // (50, 25) sat at a quarter of the width and a quarter of the height; it still does.
    assert.equal(zoomed.x, 25);
    assert.equal(zoomed.y, 12.5);
    assert.equal(zoomed.x + zoomed.w / 4, 50);
    assert.equal(zoomed.y + zoomed.h / 4, 25);
    const tail = zoomedAt(view, 2, 100, 50);
    assert.equal(tail.x, 50);
  });
});

describe('viewForBox', () => {
  it('centres a box with padding and matches the viewport aspect', () => {
    const view = viewForBox({ x: 10, y: 10, width: 20, height: 10 }, 2, 0);
    assert.equal(view.h * 2, view.w);
    assert.equal(view.x + view.w / 2, 20);
    assert.equal(view.y + view.h / 2, 15);
    assert.ok(view.w >= 20 && view.h >= 10);
  });

  it('uses a square when the aspect is unusable', () => {
    const view = viewForBox({ x: 0, y: 0, width: 10, height: 10 }, Number.NaN, 0);
    assert.equal(view.w, view.h);
  });
});

describe('initialLayers', () => {
  const meta = {
    layers: [
      { kind: 'sections', name: 'Sections', visible_default: true },
      { kind: 'lines', name: 'Lines', visible_default: true },
      { kind: 'trees', name: 'Trees', visible_default: false },
    ],
  };

  it('uses the visible-by-default layers when nothing is requested', () => {
    assert.deepEqual(initialLayers(meta, undefined), ['sections', 'lines']);
  });

  it('uses the requested layers in meta order, ignoring unknown ones', () => {
    assert.deepEqual(initialLayers(meta, ['trees', 'lines', 'nope']), ['lines', 'trees']);
    assert.deepEqual(initialLayers(meta, []), []);
  });
});

describe('normalizeHighlight', () => {
  it('needs a section; a line is optional', () => {
    assert.equal(normalizeHighlight(null), null);
    assert.equal(normalizeHighlight({ line: '3' }), null);
    assert.deepEqual(normalizeHighlight({ section: ' II ' }), { section: 'II' });
    assert.deepEqual(normalizeHighlight({ section: 'II', line: 12 }), {
      section: 'II',
      line: '12',
    });
  });
});

describe('findTargets', () => {
  /** A minimal stand-in for an SVG element with attributes. */
  function node(attrs) {
    return { getAttribute: (name) => attrs[name] ?? null };
  }
  const nodes = [
    node({ 'data-section': 'II', 'data-kind': 'section' }),
    node({ 'data-section': 'II', 'data-kind': 'line', 'data-line': '12', 'data-side': 'a' }),
    node({ 'data-section': 'II', 'data-kind': 'line', 'data-line': '12', 'data-side': 'b' }),
    node({ 'data-section': 'II', 'data-kind': 'line', 'data-line': '13', 'data-side': 'single' }),
    node({ 'data-section': 'I', 'data-kind': 'section' }),
  ];
  const svg = { querySelectorAll: () => nodes };

  it('selects the section shapes for a section alone', () => {
    assert.equal(findTargets(svg, { section: 'II' }).length, 1);
  });

  it('selects both sides of a line for a section and a line', () => {
    assert.equal(findTargets(svg, { section: 'II', line: '12' }).length, 2);
  });

  it('selects nothing for a missing line', () => {
    assert.equal(findTargets(svg, { section: 'II', line: '99' }).length, 0);
  });
});

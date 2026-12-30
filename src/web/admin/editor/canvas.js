/**
 * The editor canvas: an SVG viewport with pan and zoom. The map is drawn
 * inside one transformed group, so every element keeps its vector geometry and
 * strokes stay a constant width on screen (`vector-effect: non-scaling-stroke`).
 *
 * This module knows nothing about tools or commands. It renders a serialised
 * document, forwards pointer events in vector units, and exposes the viewport.
 */

import { createViewport, panBy, toVector, zoomAt, fitBox } from '../core/viewport.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * @typedef {{ x: number, y: number }} Point
 * @typedef {{
 *   onPointerDown?: (e: PointerEvent, v: Point, target: Element | null) => void,
 *   onPointerMove?: (e: PointerEvent, v: Point) => void,
 *   onPointerUp?: (e: PointerEvent, v: Point) => void,
 *   onPointerCancel?: (e: PointerEvent) => void,
 *   shouldCapture?: (e: PointerEvent) => boolean,
 *   shouldPan?: (e: PointerEvent, v: Point, target: Element | null) => boolean,
 *   onViewChange?: (vp: ReturnType<typeof createViewport>) => void,
 * }} CanvasHandlers
 */

/**
 * @param {HTMLElement} host
 * @param {CanvasHandlers} handlers
 */
export function createCanvas(host, handlers = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'canvas');
  svg.setAttribute('touch-action', 'none');
  svg.style.touchAction = 'none';
  svg.setAttribute('role', 'application');
  svg.setAttribute('aria-label', 'Karttanäkymä');

  const world = document.createElementNS(SVG_NS, 'g');
  world.setAttribute('class', 'world');
  const background = document.createElementNS(SVG_NS, 'g');
  background.setAttribute('class', 'background-layer');
  const layers = document.createElementNS(SVG_NS, 'g');
  layers.setAttribute('class', 'layers');
  const overlay = document.createElementNS(SVG_NS, 'g');
  overlay.setAttribute('class', 'overlay');
  world.append(background, layers, overlay);
  svg.append(world);
  host.append(svg);

  let vp = createViewport({ width: 800, height: 600 });
  let spacePan = false;
  /** @type {null | { x: number, y: number, panX: number, panY: number, pointerId: number, moved: boolean, startEvent?: PointerEvent, startV?: Point, startTarget?: Element | null }} */
  let panning = null;

  const rect = () => svg.getBoundingClientRect();
  const local = (e) => {
    const r = rect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  };

  function applyTransform() {
    world.setAttribute('transform', `matrix(${vp.zoom} 0 0 ${vp.zoom} ${vp.panX} ${vp.panY})`);
    handlers.onViewChange?.(vp);
  }

  /** Returns false while the SVG has no layout size yet (hidden, or not laid out). */
  function resize() {
    const r = rect();
    if (r.width === 0 || r.height === 0) return false;
    vp = { ...vp, width: r.width, height: r.height };
    return true;
  }

  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => resize()) : null;
  observer?.observe(host);
  observer?.observe(svg);
  window.addEventListener('resize', () => resize());

  // A first measurement can happen before the stage has a size (phones lay the
  // drawers out as overlays). Retry each frame until it does, then redraw.
  if (!resize()) {
    let frames = 0;
    const retry = () => {
      if (resize()) {
        applyTransform();
        return;
      }
      if (++frames < 300) requestAnimationFrame(retry);
    };
    requestAnimationFrame(retry);
  }

  // Touch gestures: two fingers pinch-zoom and pan. One finger stays with the
  // editor, so tapping and dragging items work as before.
  /** @type {Map<number, { x: number, y: number }>} */
  const touches = new Map();
  /** @type {null | { dist: number, mx: number, my: number, zoom: number, panX: number, panY: number }} */
  let pinch = null;

  svg.addEventListener('pointerdown', (e) => {
    const { sx, sy } = local(e);
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, { x: sx, y: sy });
      if (touches.size === 2) {
        // Second finger: stop any drawing or drag and start a pinch.
        panning = null;
        handlers.onPointerCancel?.(e);
        const [a, b] = [...touches.values()];
        pinch = {
          dist: Math.hypot(b.x - a.x, b.y - a.y) || 1,
          mx: (a.x + b.x) / 2,
          my: (a.y + b.y) / 2,
          zoom: vp.zoom,
          panX: vp.panX,
          panY: vp.panY,
        };
        svg.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
    }
    const v = toVector(vp, sx, sy);
    const target = /** @type {Element | null} */ (e.target);
    if (e.button === 1 || spacePan) {
      panning = { x: sx, y: sy, panX: vp.panX, panY: vp.panY, pointerId: e.pointerId, moved: true };
      svg.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    if (e.button !== 0) return;
    if (handlers.shouldPan?.(e, v, target)) {
      panning = {
        x: sx,
        y: sy,
        panX: vp.panX,
        panY: vp.panY,
        pointerId: e.pointerId,
        moved: false,
        startEvent: e,
        startV: v,
        startTarget: target,
      };
      return;
    }
    // Some tools need the drag to end wherever the pointer is lifted, even over another panel.
    if (handlers.shouldCapture?.(e)) svg.setPointerCapture(e.pointerId);
    handlers.onPointerDown?.(e, v, target);
  });

  // Middle-button drag pans the map. Browsers start autoscroll on a middle
  // mousedown, which cancels the pointer stream, so suppress that default here.
  svg.addEventListener('mousedown', (e) => {
    if (e.button === 1) e.preventDefault();
  });
  svg.addEventListener('auxclick', (e) => {
    if (e.button === 1) e.preventDefault();
  });

  svg.addEventListener('pointermove', (e) => {
    const { sx, sy } = local(e);
    if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
      touches.set(e.pointerId, { x: sx, y: sy });
      if (pinch && touches.size >= 2) {
        const [a, b] = [...touches.values()];
        const dist = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const base = { ...vp, zoom: pinch.zoom, panX: pinch.panX, panY: pinch.panY };
        const zoomed = zoomAt(base, pinch.mx, pinch.my, dist / pinch.dist);
        vp = panBy(zoomed, mx - pinch.mx, my - pinch.my);
        applyTransform();
        return;
      }
    }
    if (panning && panning.pointerId === e.pointerId) {
      if (!panning.moved) {
        if (Math.hypot(sx - panning.x, sy - panning.y) < 4) return;
        panning.moved = true;
        svg.setPointerCapture(e.pointerId);
      }
      vp = panBy({ ...vp, panX: panning.panX, panY: panning.panY }, sx - panning.x, sy - panning.y);
      applyTransform();
      return;
    }
    handlers.onPointerMove?.(e, toVector(vp, sx, sy));
  });

  const endPointer = (e) => {
    const wasTouch = e.pointerType === 'touch' && touches.has(e.pointerId);
    if (wasTouch) {
      touches.delete(e.pointerId);
      if (pinch) {
        if (touches.size < 2) pinch = null;
        return;
      }
    }
    if (panning && panning.pointerId === e.pointerId) {
      const p = panning;
      panning = null;
      if (!p.moved && p.startEvent && p.startV) {
        handlers.onPointerDown?.(p.startEvent, p.startV, p.startTarget ?? null);
        handlers.onPointerUp?.(e, toVector(vp, local(e).sx, local(e).sy));
      }
      return;
    }
    handlers.onPointerUp?.(e, toVector(vp, local(e).sx, local(e).sy));
  };
  svg.addEventListener('pointerup', endPointer);
  svg.addEventListener('pointercancel', (e) => {
    touches.delete(e.pointerId);
    pinch = null;
    panning = null;
    handlers.onPointerCancel?.(e);
  });

  svg.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const { sx, sy } = local(e);
      vp = zoomAt(vp, sx, sy, Math.exp(-e.deltaY * 0.0015));
      applyTransform();
    },
    { passive: false },
  );

  return {
    svg,
    world,
    layers,
    background,
    overlay,

    get viewport() {
      return vp;
    },

    /** @param {(boolean)} value true while space is held: drag pans. */
    setSpacePan(value) {
      spacePan = value;
    },

    /** Converts a client point (for example from a pointer event) to vector units. */
    toVector(clientX, clientY) {
      const r = rect();
      return toVector(vp, clientX - r.left, clientY - r.top);
    },

    /** @param {number} zoom */
    setZoom(zoom, anchor) {
      const cx = anchor?.sx ?? vp.width / 2;
      const cy = anchor?.sy ?? vp.height / 2;
      vp = zoomAt(vp, cx, cy, zoom / vp.zoom);
      applyTransform();
    },

    /** @param {{ minX: number, minY: number, maxX: number, maxY: number }} box */
    fit(box) {
      vp = fitBox(vp, box);
      applyTransform();
    },

    /** Re-applies the transform after the viewport was changed elsewhere. */
    refreshTransform: applyTransform,

    /** Replaces the viewport outright (used when a document loads). */
    setViewport(next) {
      vp = { ...vp, ...next };
      applyTransform();
    },

    destroy() {
      observer?.disconnect();
      svg.remove();
    },
  };
}

/**
 * Parses a serialised SVG into browser nodes, using the browser's own parser.
 * @param {string} text
 * @returns {Element}
 */
export function parseForCanvas(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  return doc.documentElement;
}

export { SVG_NS };

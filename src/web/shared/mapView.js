import { getTenantGateToken, requestJson, requestText } from './api.js';
import { renderTdmNotice } from './tdmNotice.js';
import { hasKey, t } from './i18n/index.js';
import { MAP_VIEW_CSS } from './mapViewStyles.js';
import { attachFeaturePopups } from '../public/features.js';
import { polygonPole, fitSectionFontSize } from '../../shared/svg/sectionNumbers.js';
import { parsePoints } from '../../shared/svg/geometry.js';
import { getPathPoints } from '../admin/core/geometry.js';
import {
  HIGHLIGHT_BUILTIN,
  HIGHLIGHT_KEYS,
  loadColorChoices,
  pickColorDefaults,
  saveColorChoices,
} from './highlightColors.js';

/** Pixels a pointer may move before it counts as a drag rather than a tap. */
const DRAG_SLOP_PX = 4;

/**
 * The public map viewer: fetches the meta and the SVG of a published map,
 * draws it, and handles pan, zoom, layer toggles, section highlighting and
 * deep links. Used by the public page and by the embed widget (inside a
 * Shadow DOM root).
 *
 * The SVG is parsed with DOMParser and its nodes are imported, never set with
 * innerHTML.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Zoom limits relative to the full map: 10 % and 4000 %. */
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 40;
/** One +/- button press, or one wheel notch, scales by this factor. */
export const ZOOM_STEP = 1.25;
const WHEEL_STEP = 1.15;
const FIT_PADDING_RATIO = 0.1;
/** Grave marker radius as a share of the map's larger side. */
const GRAVE_MARKER_RATIO = 0.012;

/** Constructed stylesheets per root, so mounting twice does not add copies. */
const adopted = new WeakMap();

/**
 * @typedef {{ x: number, y: number, w: number, h: number }} View
 * @typedef {{ kind: string, name: string, visible_default: boolean }} LayerMeta
 * @typedef {{ asset: string, dx: number, dy: number, scale: number, opacity: number,
 *   visible_default: boolean, width: number, height: number }} BackgroundMeta
 * @typedef {{ name: string, version_no: number, published_at: string,
 *   layers: LayerMeta[], background: BackgroundMeta | null }} MapMeta
 * @typedef {{ section: string, line?: string }} Highlight
 * @typedef {{ apiBase: string, tenant: string, graveyard: string, layers?: string[],
 *   highlight?: Highlight | null, height?: string, title?: string }} MapViewOptions
 */

/**
 * Parses a viewBox attribute. Anything unusable falls back to a 1000 × 1000 box.
 * @param {string | null | undefined} value
 * @returns {View}
 */
export function parseViewBox(value) {
  const parts = String(value ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
    return { x: parts[0], y: parts[1], w: parts[2], h: parts[3] };
  }
  return { x: 0, y: 0, w: 1000, h: 1000 };
}

/**
 * Keeps a view inside the zoom limits (relative to the full map `base`) and
 * keeps the map's aspect ratio. The centre of the view is preserved.
 *
 * @param {View} view
 * @param {View} base the full map
 * @returns {View}
 */
export function clampView(view, base) {
  const minW = base.w / MAX_ZOOM;
  const maxW = base.w / MIN_ZOOM;
  const w = Math.min(maxW, Math.max(minW, view.w));
  const h = w * (base.h / base.w);
  return { x: view.x + (view.w - w) / 2, y: view.y + (view.h - h) / 2, w, h };
}

/**
 * The view that shows `box` with padding, at the viewport's aspect ratio.
 * @param {{ x: number, y: number, width: number, height: number }} box
 * @param {number} aspect viewport width / height
 * @param {number} padding in map units
 * @returns {View}
 */
export function viewForBox(box, aspect, padding) {
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const w = Math.max(box.width + 2 * padding, (box.height + 2 * padding) * ratio);
  const h = w / ratio;
  return {
    x: box.x + box.width / 2 - w / 2,
    y: box.y + box.height / 2 - h / 2,
    w,
    h,
  };
}

/**
 * Zoom by `factor` around the point (cx, cy) in map units; the point stays put.
 * @param {View} view
 * @param {number} factor greater than 1 zooms in
 * @param {number} cx
 * @param {number} cy
 * @returns {View} not yet clamped
 */
export function zoomedAt(view, factor, cx, cy) {
  return {
    x: cx - (cx - view.x) / factor,
    y: cy - (cy - view.y) / factor,
    w: view.w / factor,
    h: view.h / factor,
  };
}

/**
 * Which layers to draw first: the ones requested by the caller (in meta
 * order), or the ones that are visible by default.
 *
 * @param {MapMeta} meta
 * @param {string[] | undefined} requested
 * @returns {string[]}
 */
export function initialLayers(meta, requested) {
  const known = meta.layers.map((layer) => layer.kind);
  if (Array.isArray(requested)) return known.filter((kind) => requested.includes(kind));
  return meta.layers.filter((layer) => layer.visible_default).map((layer) => layer.kind);
}

/**
 * A highlight from a deep link or the section picker. A line needs a section.
 * @param {{ section?: unknown, line?: unknown } | null | undefined} value
 * @returns {Highlight | null}
 */
export function normalizeHighlight(value) {
  const section = typeof value?.section === 'string' ? value.section.trim() : '';
  if (!section) return null;
  const line = value?.line === undefined || value.line === null ? '' : String(value.line).trim();
  return line ? { section, line } : { section };
}

/**
 * Elements that a highlight selects. A section alone selects the section
 * shapes; a section and a line select every row of that pair (both sides).
 *
 * @param {Element} svg
 * @param {Highlight} target
 * @returns {Element[]}
 */
export function findTargets(svg, target) {
  // Grave shapes carry section and line too, but they are not rows: a row's
  // highlight must not pick them up.
  const named = Array.from(svg.querySelectorAll('[data-section]')).filter(
    (node) =>
      node.getAttribute('data-section') === target.section &&
      node.getAttribute('data-kind') !== 'grave-shape',
  );
  if (target.line !== undefined) {
    return named.filter((node) => node.getAttribute('data-line') === target.line);
  }
  const shapes = named.filter((node) => node.getAttribute('data-kind') === 'section');
  return shapes.length > 0 ? shapes : named;
}

/**
 * Mounts the viewer into `container` (an element, or a shadow root). Returns
 * a handle with destroy(). A failed load is shown in the viewer's status line
 * rather than thrown.
 *
 * @param {Element | ShadowRoot} container
 * @param {MapViewOptions} options
 * @returns {Promise<{ destroy: () => void }>}
 */
export async function mountMapView(container, options) {
  const root = container.getRootNode();
  const doc = /** @type {Document} */ (container.ownerDocument ?? root);
  adoptStyles(root);

  const base = `${options.apiBase}/${encodeURIComponent(options.tenant)}/${encodeURIComponent(options.graveyard)}`;
  const controller = new AbortController();
  const collator = new Intl.Collator('fi', { numeric: true, sensitivity: 'base' });

  const ui = buildUi(doc, options);
  container.replaceChildren(ui.wrap);

  /** @type {{ meta: MapMeta | null, base: View | null, view: View | null, enabled: string[],
   *   bgOn: boolean, bgEl: Element | null, highlight: Highlight | null, loadToken: number,
   *   disposed: boolean, pointers: Map<number, { x: number, y: number }>,
   *   tap: { id: number, x: number, y: number, moved: boolean } | null,
   *   lastClick: { x: number, y: number } | null }} */
  const state = {
    meta: null,
    base: null,
    view: null,
    enabled: [],
    bgOn: false,
    bgEl: null,
    highlight: normalizeHighlight(options.highlight),
    loadToken: 0,
    disposed: false,
    tap: null,
    lastClick: null,
    grave: null,
    /** @type {{ index: number } | null} the stepped presentation, when it is on */
    stepper: null,
    /** Colours the visitor picked, and the map's own defaults. */
    colorChoices: loadColorChoices(),
    colorDefaults: /** @type {Record<string, string>} */ ({}),
    graveNodes: [],
    graveRows: [],
    pointers: new Map(),
  };
  const { svg, viewport, status } = ui;
  attachFeaturePopups(svg, {
    container: root,
    apiBase: options.apiBase,
    tenant: options.tenant,
    graveyard: options.graveyard,
  });

  /** @param {string} text @param {'error' | ''} [tone] */
  const setStatus = (text, tone = '') => {
    status.textContent = text;
    status.dataset.tone = tone;
  };

  /** @param {View} view */
  const applyView = (view) => {
    if (!state.base) return;
    const next = clampView(view, state.base);
    state.view = next;
    svg.setAttribute('viewBox', `${next.x} ${next.y} ${next.w} ${next.h}`);
  };

  const fit = () => state.base && applyView(state.base);

  /** @param {number} factor @param {number} cx @param {number} cy */
  const zoomAt = (factor, cx, cy) => state.view && applyView(zoomedAt(state.view, factor, cx, cy));

  /** @param {number} clientX @param {number} clientY @returns {{ x: number, y: number } | null} */
  const toMap = (clientX, clientY) => {
    const matrix = typeof svg.getScreenCTM === 'function' ? svg.getScreenCTM() : null;
    if (!matrix) return null;
    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    const mapped = point.matrixTransform(matrix.inverse());
    return { x: mapped.x, y: mapped.y };
  };

  const zoomCentre = (factor) => {
    if (!state.view) return;
    zoomAt(factor, state.view.x + state.view.w / 2, state.view.y + state.view.h / 2);
  };

  const pan = (dx, dy) => {
    if (!state.view) return;
    applyView({ x: state.view.x + dx, y: state.view.y + dy, w: state.view.w, h: state.view.h });
  };

  /** @param {Element[]} nodes */
  const zoomToNodes = (nodes) => {
    let box = null;
    for (const node of nodes) {
      if (typeof (/** @type {SVGGraphicsElement} */ (node).getBBox) !== 'function') continue;
      const bbox = /** @type {SVGGraphicsElement} */ (node).getBBox();
      if (bbox.width === 0 && bbox.height === 0) continue;
      box = box ? unionBox(box, bbox) : bbox;
    }
    if (!box || !state.base) return;
    const padding = Math.max(box.width, box.height) * FIT_PADDING_RATIO + 2;
    const aspect =
      viewport.clientWidth > 0 && viewport.clientHeight > 0
        ? viewport.clientWidth / viewport.clientHeight
        : 1;
    applyView(viewForBox(box, aspect, padding));
  };

  /** @param {Highlight | null} target @param {{ zoom?: boolean }} [opts] */
  const highlight = (target, { zoom = true } = {}) => {
    state.highlight = target;
    for (const node of svg.querySelectorAll('.sm-hl')) unmarkHl(node);
    ui.sectionSelect.value = target ? target.section : '';
    if (!target) {
      setStatus('');
      return;
    }
    const label = describeTarget(target);
    const matches = findTargets(svg, target);
    if (matches.length === 0) {
      setStatus(t('map.notFound', { target: label }), 'error');
      return;
    }
    for (const node of matches) markHl(node);
    setStatus(t('map.highlighted', { target: label }));
    if (zoom) zoomToNodes(matches);
  };

  /**
   * Highlights a node with the colour of its kind: sections blue, grave lines
   * orange. The grave itself is drawn as a red marker, not here.
   * @param {Element} node
   */
  const markHl = (node) => {
    node.classList.add('sm-hl');
    node.classList.add(
      node.getAttribute('data-kind') === 'section' ? 'sm-hl-section' : 'sm-hl-line',
    );
  };

  /** @param {Element} node */
  const unmarkHl = (node) => {
    node.classList.remove('sm-hl', 'sm-hl-section', 'sm-hl-line', 'sm-hl-grave-shape');
  };

  /**
   * The derived grave shape of a locate result, from the published map. Empty
   * on maps published before grave shapes, so callers fall back to the marker.
   * @param {any} result
   * @returns {Element[]}
   */
  const graveShapeNodes = (result) =>
    Array.from(svg.querySelectorAll('[data-kind="grave-shape"]')).filter(
      (node) =>
        node.getAttribute('data-section') === String(result.section) &&
        node.getAttribute('data-line') === String(result.line) &&
        node.getAttribute('data-place') === String(result.place),
    );

  /** Highlights the grave shape of a result in the grave colour. */
  const highlightGraveShape = (result) => {
    for (const node of graveShapeNodes(result)) {
      node.classList.add('sm-hl-grave-shape');
      state.graveRows.push(node);
    }
  };

  /** Sets the highlight colours: the visitor's choice, else the map's default, else built in. */
  const effectiveColors = () => {
    const out = {};
    for (const key of HIGHLIGHT_KEYS) {
      out[key] = state.colorChoices[key] ?? state.colorDefaults[key] ?? HIGHLIGHT_BUILTIN[key];
    }
    return out;
  };

  const applyColors = () => {
    const colors = effectiveColors();
    for (const key of HIGHLIGHT_KEYS) svg.style.setProperty(`--sm-hl-${key}`, colors[key]);
    for (const key of HIGHLIGHT_KEYS) ui.colorInputs[key].value = colors[key];
  };

  /** Removes a grave drawing (marker, label and row highlight). */
  const clearGraveDrawing = () => {
    for (const node of state.graveRows) unmarkHl(node);
    for (const node of state.graveNodes) node.remove();
    state.graveNodes = [];
    state.graveRows = [];
  };

  /**
   * Highlights the rows of a locate result and draws its point. An estimated
   * point is marked as such. Zooms to the rows and the point when asked.
   * @param {any} result a locate response
   * @param {{ zoom?: boolean }} [opts]
   */
  const drawGrave = (result, { zoom = true } = {}) => {
    clearGraveDrawing();
    if (!result) return;
    const rows = findTargets(svg, { section: String(result.section), line: String(result.line) });
    const sections = sectionNodes(String(result.section));
    const highlighted = [...sections, ...rows];
    for (const node of highlighted) markHl(node);
    state.graveRows = highlighted;
    highlightGraveShape(result);
    const nodes = [...rows, ...addMarker(result, '')];
    if (zoom && nodes.length > 0) zoomToNodes(nodes);
  };

  /** The section shapes of one section name. */
  const sectionNodes = (section) =>
    Array.from(svg.querySelectorAll('[data-kind="section"]')).filter(
      (node) => node.getAttribute('data-section') === section,
    );

  /** Grave lines of one section and line, both sides, without the section shape. */
  const lineNodes = (result) =>
    findTargets(svg, { section: String(result.section), line: String(result.line) }).filter(
      (node) => node.getAttribute('data-kind') !== 'section',
    );

  /**
   * Draws the grave point of a locate result. An estimated point is marked as
   * such. `extraClass` adds a class to the marker (the stepped mode uses it).
   * @param {any} result
   * @param {string} extraClass
   * @returns {Element[]} the marker and its label, empty when there is no point
   */
  const addMarker = (result, extraClass) => {
    if (!result.point || !state.base) return [];
    const estimated = result.point_kind === 'estimated';
    const r = Math.max(state.base.w, state.base.h) * GRAVE_MARKER_RATIO;
    const marker = doc.createElementNS(SVG_NS, 'circle');
    marker.setAttribute(
      'class',
      ['sm-grave-marker', estimated ? 'sm-grave-estimated' : '', extraClass]
        .filter(Boolean)
        .join(' '),
    );
    marker.setAttribute('cx', String(result.point.x));
    marker.setAttribute('cy', String(result.point.y));
    marker.setAttribute('r', String(r));
    marker.setAttribute('stroke-width', String(r * 0.3));
    if (estimated) marker.setAttribute('stroke-dasharray', `${r * 0.5} ${r * 0.35}`);
    const title = doc.createElementNS(SVG_NS, 'title');
    title.textContent = estimated ? t('search.estimated') : t('search.marker');
    marker.appendChild(title);
    svg.appendChild(marker);
    state.graveNodes.push(marker);
    const created = [marker];
    if (estimated) {
      const label = doc.createElementNS(SVG_NS, 'text');
      label.setAttribute('class', 'sm-grave-label');
      label.setAttribute('x', String(result.point.x + r * 1.2));
      label.setAttribute('y', String(result.point.y));
      label.setAttribute('font-size', String(r * 1.6));
      label.textContent = t('search.estimated');
      svg.appendChild(label);
      state.graveNodes.push(label);
      created.push(label);
    }
    return created;
  };

  /** Removes the simple-map presentation: section numbers and the lines' hiding. */
  const clearSimple = () => {
    svg.classList.remove('sm-simple');
    svg.querySelector('.sm-section-numbers')?.remove();
  };

  /**
   * Adds one number per section, at the section's pole of inaccessibility and
   * sized to fit inside it, as the admin preview does. A number therefore stays
   * inside an irregular or concave section.
   */
  const addSectionNumbers = () => {
    if (svg.querySelector('.sm-section-numbers')) return;
    const group = doc.createElementNS(SVG_NS, 'g');
    group.setAttribute('class', 'sm-section-numbers');
    group.setAttribute('pointer-events', 'none');
    const maxFont = state.base ? Math.max(state.base.w, state.base.h) / 14 : 1000;
    for (const node of svg.querySelectorAll('[data-kind="section"]')) {
      const name = node.getAttribute('data-section');
      if (!name) continue;
      const points =
        node.nodeName === 'path'
          ? getPathPoints(node)
          : parsePoints(node.getAttribute('points') ?? '');
      const pole = polygonPole(points);
      if (!pole) continue;
      const fontSize = fitSectionFontSize(name, pole.radius, maxFont);
      if (!(fontSize > 0)) continue;
      const text = doc.createElementNS(SVG_NS, 'text');
      text.setAttribute('class', 'sm-section-number');
      text.setAttribute('x', String(pole.x));
      text.setAttribute('y', String(pole.y + 0.36 * fontSize));
      text.setAttribute('font-size', String(fontSize));
      text.setAttribute('font-weight', '700');
      text.setAttribute('stroke-width', String(fontSize * 0.14));
      text.textContent = name;
      group.appendChild(text);
    }
    svg.appendChild(group);
  };

  /** The stepped presentation, in this order. Each step adds one thing. */
  const STEP_NAMES = [
    'simple',
    'sectionRed',
    'lines',
    'lineRed',
    'zoomSection',
    'graves',
    'graveRed',
  ];

  /**
   * Runs one stepped step for a locate result. Zoom happens only for the
   * zoomSection step and only when `zoom` is set.
   * @param {string} name
   * @param {any} result
   * @param {boolean} zoom
   */
  const runStep = (name, result, zoom) => {
    if (name === 'simple') {
      svg.classList.add('sm-simple');
      addSectionNumbers();
    } else if (name === 'sectionRed') {
      for (const node of sectionNodes(String(result.section))) {
        markHl(node);
        state.graveRows.push(node);
      }
    } else if (name === 'lines') {
      svg.classList.remove('sm-simple');
    } else if (name === 'lineRed') {
      for (const node of lineNodes(result)) {
        markHl(node);
        state.graveRows.push(node);
      }
    } else if (name === 'zoomSection') {
      if (zoom) zoomToNodes(sectionNodes(String(result.section)));
    } else if (name === 'graves') {
      addMarker(result, 'sm-grave-pending');
    } else if (name === 'graveRed') {
      for (const node of state.graveNodes) node.classList.remove('sm-grave-pending');
      highlightGraveShape(result);
    }
  };

  /**
   * Clears the stepped visuals and runs the steps up to `index` again. Used
   * after the map is reloaded, so the presentation comes back as it was.
   * @param {number} index
   * @param {boolean} zoom zoom on the last step shown
   */
  const runStepsThrough = (index, zoom) => {
    clearSimple();
    clearGraveDrawing();
    for (let i = 0; i <= index; i++) {
      runStep(STEP_NAMES[i], state.grave, zoom && i === index);
    }
  };

  /** Shows the status line text of a stepped step. */
  const stepStatus = (index) => {
    const result = state.grave;
    setStatus(
      t(`map.step.${STEP_NAMES[index]}`, {
        section: String(result.section),
        line: String(result.line),
      }),
    );
  };

  /**
   * Stepped mode for a locate result: the simple map is shown first, then the
   * visitor moves on with nextStep(). Returns whether there are no steps left.
   * @param {any} result
   */
  const presentStepped = (result) => {
    state.grave = result;
    state.stepper = { index: 0 };
    runStepsThrough(0, false);
    stepStatus(0);
    return { done: false, step: 1, total: STEP_NAMES.length };
  };

  /** Shows the next stepped step. Returns whether there are no steps left. */
  const nextStep = () => {
    if (!state.stepper || !state.grave) return { done: true, step: 0, total: 0 };
    const last = STEP_NAMES.length - 1;
    if (state.stepper.index < last) {
      state.stepper.index += 1;
      runStepsThrough(state.stepper.index, true);
      stepStatus(state.stepper.index);
    }
    return {
      done: state.stepper.index === last,
      step: state.stepper.index + 1,
      total: STEP_NAMES.length,
    };
  };

  /** @param {any} result a locate response from the public API */
  const highlightGrave = (result) => {
    state.stepper = null;
    clearSimple();
    state.grave = result;
    drawGrave(result, { zoom: true });
  };

  const clearGrave = () => {
    state.stepper = null;
    clearSimple();
    state.grave = null;
    clearGraveDrawing();
  };

  const refreshSections = () => {
    const names = new Set();
    for (const node of svg.querySelectorAll('[data-section]')) {
      const name = node.getAttribute('data-section');
      if (name) names.add(name);
    }
    const sorted = [...names].sort(collator.compare);
    const options = [ui.make('option', { value: '', text: t('map.sectionsPlaceholder') })];
    for (const name of sorted) options.push(ui.make('option', { value: name, text: name }));
    ui.sectionSelect.replaceChildren(...options);
  };

  const renderBackground = () => {
    state.bgEl?.remove();
    state.bgEl = null;
    const items =
      state.meta?.backgrounds ?? (state.meta?.background ? [state.meta.background] : []);
    if (items.length === 0 || !state.bgOn) return;
    const group = doc.createElementNS(SVG_NS, 'g');
    group.setAttribute('class', 'sm-background-group');
    for (const bg of items) {
      if (bg.visible_default === false) continue;
      if (bg.type === 'tileset' || Array.isArray(bg.tiles)) {
        const tsGroup = doc.createElementNS(SVG_NS, 'g');
        tsGroup.setAttribute('class', 'sm-background sm-background-tileset');
        tsGroup.setAttribute('transform', `translate(${bg.dx} ${bg.dy}) scale(${bg.scale})`);
        tsGroup.setAttribute('opacity', String(bg.opacity));
        for (const tile of bg.tiles ?? []) {
          const image = doc.createElementNS(SVG_NS, 'image');
          image.setAttribute('x', String(tile.x));
          image.setAttribute('y', String(tile.y));
          image.setAttribute('width', String(tile.width));
          image.setAttribute('height', String(tile.height));
          image.setAttribute('preserveAspectRatio', 'none');
          const token = getTenantGateToken(options.apiBase, options.tenant);
          const suffix = token ? `?gate_token=${encodeURIComponent(token)}` : '';
          image.setAttribute('href', `${base}/assets/${encodeURIComponent(tile.asset)}${suffix}`);
          tsGroup.appendChild(image);
        }
        group.appendChild(tsGroup);
      } else if (bg.asset) {
        const image = doc.createElementNS(SVG_NS, 'image');
        image.setAttribute('class', 'sm-background');
        image.setAttribute('x', '0');
        image.setAttribute('y', '0');
        image.setAttribute('width', String(bg.width));
        image.setAttribute('height', String(bg.height));
        const token = getTenantGateToken(options.apiBase, options.tenant);
        const suffix = token ? `?gate_token=${encodeURIComponent(token)}` : '';
        image.setAttribute('href', `${base}/assets/${encodeURIComponent(bg.asset)}${suffix}`);
        image.setAttribute('transform', `translate(${bg.dx} ${bg.dy}) scale(${bg.scale})`);
        image.setAttribute('opacity', String(bg.opacity));
        group.appendChild(image);
      }
    }
    svg.insertBefore(group, svg.firstChild);
    state.bgEl = group;
  };

  /**
   * Fetches the SVG for the enabled layers and draws it. The newest request
   * wins, so a quick sequence of toggles cannot leave an older map on screen.
   * @param {{ firstLoad?: boolean, zoomHighlight?: boolean }} [opts]
   */
  const loadMap = async ({ firstLoad = false, zoomHighlight = false } = {}) => {
    const token = ++state.loadToken;
    const params = new URLSearchParams({ layers: state.enabled.join(',') });
    if (state.bgOn) params.set('background', '1');
    const text = await requestText(`${base}/map?${params}`, {
      accept: 'image/svg+xml',
      signal: controller.signal,
    });
    if (state.disposed || token !== state.loadToken) return;

    const parsed = new DOMParser().parseFromString(text, 'image/svg+xml');
    if (parsed.getElementsByTagName('parsererror').length > 0) {
      throw new Error('The map is not valid SVG');
    }
    const source = parsed.documentElement;

    svg.replaceChildren();
    for (const child of Array.from(source.childNodes)) {
      if (child.nodeType === 1) svg.appendChild(doc.importNode(child, true));
    }
    if (firstLoad || !state.base) {
      state.base = parseViewBox(source.getAttribute('viewBox'));
      applyView(state.base);
    } else {
      applyView(state.view ?? state.base);
    }
    drawRowLabels();
    renderBackground();
    refreshSections();
    highlight(state.highlight, { zoom: zoomHighlight });
    if (state.stepper) runStepsThrough(state.stepper.index, false);
    else drawGrave(state.grave, { zoom: false });
  };

  function drawRowLabels() {
    const fontSize = Math.max(
      2,
      Math.min(16, Math.max(state.base?.w ?? 1000, state.base?.h ?? 1000) / 100),
    );
    const labels = doc.createElementNS(SVG_NS, 'g');
    labels.setAttribute('class', 'sm-row-labels');
    for (const row of svg.querySelectorAll('[data-kind="line"], [data-kind="row"]')) {
      const bbox = row.getBBox?.();
      if (!bbox) continue;
      const label = doc.createElementNS(SVG_NS, 'text');
      label.setAttribute('x', String(bbox.x + bbox.width / 2));
      label.setAttribute('y', String(bbox.y + bbox.height / 2));
      label.setAttribute('font-size', String(fontSize));
      label.setAttribute('class', 'sm-row-label');
      label.textContent =
        row.getAttribute('data-line-label') ?? row.getAttribute('data-line') ?? '';
      labels.appendChild(label);
    }
    svg.appendChild(labels);
  }

  const buildLayerControls = (meta) => {
    const boxes = [];
    for (const layer of meta.layers) {
      const input = ui.make('input', { type: 'checkbox', value: layer.kind });
      input.checked = state.enabled.includes(layer.kind);
      input.addEventListener('change', () => {
        state.enabled = meta.layers
          .map((item) => item.kind)
          .filter((kind) => (kind === layer.kind ? input.checked : state.enabled.includes(kind)));
        loadMap().catch(onLoadError);
      });
      boxes.push(ui.make('label', {}, [input, layerLabel(layer)]));
    }
    if ((meta.backgrounds?.length ?? 0) > 0 || meta.background) {
      const input = ui.make('input', { type: 'checkbox', value: 'background' });
      input.checked = state.bgOn;
      input.addEventListener('change', () => {
        state.bgOn = input.checked;
        renderBackground();
      });
      boxes.push(ui.make('label', {}, [input, t('map.background')]));
    }
    ui.layerBox.replaceChildren(...boxes);
  };

  const onLoadError = (err) => {
    if (state.disposed || err?.name === 'AbortError') return;
    if (err?.status === 404) setStatus(t('map.notPublished'), 'error');
    else if (err?.status === 0) setStatus(t('error.network'), 'error');
    else setStatus(t('map.loadFailed'), 'error');
  };

  // Pointer handling: one pointer pans, two pinch-zoom around their midpoint.
  svg.addEventListener('pointerdown', (event) => {
    if (!state.base) return;
    // A single pointer that stays put is a tap; a second pointer cancels it.
    state.tap =
      state.pointers.size === 0
        ? { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
        : null;
    state.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    svg.classList.add('sm-dragging');
  });
  // Middle-button drag pans the map. Browsers start autoscroll on a middle
  // mousedown, which cancels the pointer stream, so suppress that default here.
  svg.addEventListener('mousedown', (event) => {
    if (event.button === 1) event.preventDefault();
  });
  svg.addEventListener('auxclick', (event) => {
    if (event.button === 1) event.preventDefault();
  });
  svg.addEventListener('pointermove', (event) => {
    const previous = state.pointers.get(event.pointerId);
    if (!previous) return;
    const current = { x: event.clientX, y: event.clientY };
    if (state.tap && state.tap.id === event.pointerId) {
      const travelled = Math.hypot(current.x - state.tap.x, current.y - state.tap.y);
      if (travelled > 6) state.tap.moved = true;
      // Capture only once the pointer really drags; capturing earlier sends a tap's click to the map.
      if (travelled > DRAG_SLOP_PX && !svg.hasPointerCapture(event.pointerId)) {
        svg.setPointerCapture(event.pointerId);
      }
    }
    const others = [...state.pointers.entries()]
      .filter(([id]) => id !== event.pointerId)
      .map(([, point]) => point);
    if (others.length === 0) {
      const from = toMap(previous.x, previous.y);
      const to = toMap(current.x, current.y);
      if (from && to) pan(from.x - to.x, from.y - to.y);
    } else {
      const other = others[0];
      const before = distance(previous, other);
      const after = distance(current, other);
      const mid = toMap((current.x + other.x) / 2, (current.y + other.y) / 2);
      if (before > 0 && after > 0 && mid) zoomAt(after / before, mid.x, mid.y);
    }
    state.pointers.set(event.pointerId, current);
  });
  const endPointer = (event) => {
    if (state.tap && state.tap.id === event.pointerId) {
      if (event.type === 'pointerup' && !state.tap.moved) {
        state.lastClick = toMap(event.clientX, event.clientY);
      }
      state.tap = null;
    }
    state.pointers.delete(event.pointerId);
    if (state.pointers.size === 0) svg.classList.remove('sm-dragging');
  };
  svg.addEventListener('pointerup', endPointer);
  svg.addEventListener('pointercancel', endPointer);
  svg.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      const point = toMap(event.clientX, event.clientY);
      if (point) zoomAt(event.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP, point.x, point.y);
    },
    { passive: false },
  );
  viewport.addEventListener('keydown', (event) => {
    if (!state.view) return;
    const step = state.view.w * 0.1;
    switch (event.key) {
      case 'ArrowLeft':
        pan(-step, 0);
        break;
      case 'ArrowRight':
        pan(step, 0);
        break;
      case 'ArrowUp':
        pan(0, -step);
        break;
      case 'ArrowDown':
        pan(0, step);
        break;
      case '+':
      case '=':
        zoomCentre(ZOOM_STEP);
        break;
      case '-':
      case '_':
        zoomCentre(1 / ZOOM_STEP);
        break;
      case '0':
        fit();
        break;
      default:
        return;
    }
    event.preventDefault();
  });

  ui.zoomIn.addEventListener('click', () => zoomCentre(ZOOM_STEP));
  ui.zoomOut.addEventListener('click', () => zoomCentre(1 / ZOOM_STEP));
  ui.fit.addEventListener('click', fit);
  ui.colorButton.addEventListener('click', () => {
    ui.colorPanel.hidden = !ui.colorPanel.hidden;
    ui.colorButton.setAttribute('aria-expanded', String(!ui.colorPanel.hidden));
  });
  for (const key of HIGHLIGHT_KEYS) {
    ui.colorInputs[key].addEventListener('input', () => {
      state.colorChoices = { ...state.colorChoices, [key]: ui.colorInputs[key].value };
      saveColorChoices(state.colorChoices);
      applyColors();
    });
  }
  ui.colorReset.addEventListener('click', () => {
    state.colorChoices = {};
    saveColorChoices(state.colorChoices);
    applyColors();
  });
  ui.sectionSelect.addEventListener('change', () => {
    const section = ui.sectionSelect.value;
    highlight(section ? { section } : null);
  });

  setStatus(t('map.loading'));
  try {
    state.meta = await requestJson(`${base}/meta`, { signal: controller.signal });
  } catch (err) {
    onLoadError(err);
    return viewApi();
  }
  state.enabled = initialLayers(state.meta, options.layers);
  state.colorDefaults = pickColorDefaults(state.meta?.highlight_colors);
  applyColors();
  state.bgOn = Boolean(state.meta?.background?.visible_default);
  buildLayerControls(state.meta);
  if (state.meta?.notice) {
    ui.notice.replaceChildren(renderTdmNotice(doc, state.meta.notice));
  }
  try {
    await loadMap({ firstLoad: true, zoomHighlight: Boolean(state.highlight) });
    if (!state.highlight) setStatus('');
  } catch (err) {
    onLoadError(err);
  }

  /** The handle the caller gets back. */
  function viewApi() {
    return {
      destroy,
      highlightGrave,
      clearGrave,
      presentStepped,
      nextStep,
      lastClick: () => state.lastClick,
    };
  }

  /** Stops requests and removes the viewer from the container. */
  function destroy() {
    state.disposed = true;
    controller.abort();
    container.replaceChildren();
  }

  return viewApi();
}

/**
 * Builds the viewer's DOM. Every node is created with the DOM API.
 * @param {Document} doc
 * @param {MapViewOptions} options
 */
function buildUi(doc, options) {
  /**
   * @param {string} tag
   * @param {Record<string, string | number | boolean | undefined>} [attrs]
   * @param {Array<Node | string>} [children]
   */
  const make = (tag, attrs = {}, children = []) => {
    const node = doc.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) {
      if (value === undefined || value === false) continue;
      if (name === 'text') node.textContent = String(value);
      else node.setAttribute(name, value === true ? '' : String(value));
    }
    node.append(...children);
    return node;
  };

  const wrap = make('div', { class: 'sm-root' });
  if (options.title) wrap.append(make('h1', { text: options.title }));

  const zoomIn = make('button', {
    type: 'button',
    class: 'sm-btn',
    text: '+',
    'aria-label': t('map.zoomIn'),
    title: t('map.zoomIn'),
  });
  const zoomOut = make('button', {
    type: 'button',
    class: 'sm-btn',
    text: '−',
    'aria-label': t('map.zoomOut'),
    title: t('map.zoomOut'),
  });
  const fit = make('button', { type: 'button', class: 'sm-btn', text: t('map.fit') });
  const sectionSelect = make('select', { class: 'sm-select', 'aria-label': t('map.sections') });
  const sectionLabel = make('label', { class: 'sm-select-label' }, [
    make('span', { text: t('map.sections') }),
    sectionSelect,
  ]);
  const layerBox = make('div', {
    class: 'sm-layers',
    role: 'group',
    'aria-label': t('map.layers'),
  });
  const colorButton = make('button', {
    type: 'button',
    class: 'sm-btn',
    text: '⚙',
    'aria-label': t('map.colors.open'),
    'aria-expanded': 'false',
    title: t('map.colors.open'),
  });
  const colorInputs = {};
  const colorRows = [];
  for (const key of HIGHLIGHT_KEYS) {
    const input = /** @type {HTMLInputElement} */ (
      make('input', { type: 'color', 'aria-label': t(`map.colors.${key}`) })
    );
    colorInputs[key] = input;
    colorRows.push(make('label', {}, [t(`map.colors.${key}`), input]));
  }
  const colorReset = make('button', {
    type: 'button',
    class: 'sm-btn',
    text: t('map.colors.reset'),
  });
  const colorPanel = make(
    'div',
    { class: 'sm-colors', role: 'group', 'aria-label': t('map.colors.title'), hidden: true },
    [make('p', { text: t('map.colors.title') }), ...colorRows, colorReset],
  );
  const toolbar = make(
    'div',
    { class: 'sm-toolbar', role: 'toolbar', 'aria-label': t('map.label') },
    [zoomIn, zoomOut, fit, sectionLabel, layerBox, colorButton],
  );

  const svg = /** @type {SVGSVGElement} */ (doc.createElementNS(SVG_NS, 'svg'));
  svg.setAttribute('class', 'sm-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', t('map.label'));
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

  const viewport = make(
    'div',
    { class: 'sm-viewport', tabindex: '0', role: 'application', 'aria-label': t('map.label') },
    [svg],
  );
  if (options.height) /** @type {HTMLElement} */ (viewport).style.height = options.height;
  const status = make('div', { class: 'sm-status', role: 'status', 'aria-live': 'polite' });

  // The TDM notice (P12) is filled once the meta is loaded; it is never collapsed.
  const notice = make('div', { class: 'sm-tdm-host' });
  wrap.append(toolbar, colorPanel, viewport, status, notice);
  return {
    colorButton: /** @type {HTMLElement} */ (colorButton),
    colorPanel: /** @type {HTMLElement} */ (colorPanel),
    colorInputs: /** @type {Record<'section' | 'line' | 'grave', HTMLInputElement>} */ (
      colorInputs
    ),
    colorReset: /** @type {HTMLElement} */ (colorReset),
    wrap,
    notice: /** @type {HTMLElement} */ (notice),
    svg,
    viewport: /** @type {HTMLElement} */ (viewport),
    status: /** @type {HTMLElement} */ (status),
    zoomIn: /** @type {HTMLElement} */ (zoomIn),
    zoomOut: /** @type {HTMLElement} */ (zoomOut),
    fit: /** @type {HTMLElement} */ (fit),
    sectionSelect: /** @type {HTMLSelectElement} */ (sectionSelect),
    layerBox,
    make,
  };
}

/** @param {Highlight} target */
function describeTarget(target) {
  if (target.line !== undefined) {
    return t('map.sectionLine', { section: target.section, line: target.line });
  }
  return t('map.section', { section: target.section });
}

/** @param {LayerMeta} layer */
function layerLabel(layer) {
  const key = `layer.${layer.kind}`;
  return hasKey(key) ? t(key) : layer.name;
}

/** @param {{ x: number, y: number }} a @param {{ x: number, y: number }} b */
function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** @param {{ x: number, y: number, width: number, height: number }} a @param {{ x: number, y: number, width: number, height: number }} b */
function unionBox(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: right - x, height: bottom - y };
}

/** @param {Document | ShadowRoot | Node} root */
function adoptStyles(root) {
  if (adopted.has(root) || typeof CSSStyleSheet === 'undefined') return;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(MAP_VIEW_CSS);
  const target = /** @type {Document | ShadowRoot} */ (root);
  target.adoptedStyleSheets = [...target.adoptedStyleSheets, sheet];
  adopted.set(root, sheet);
}

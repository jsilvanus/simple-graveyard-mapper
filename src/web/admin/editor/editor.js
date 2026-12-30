/**
 * The map editor page: toolbar, layers, background alignment, section tool,
 * precision entry, autosave, validation, publish and legacy import. Geometry
 * changes go through `core/editOps.js` as undoable commands; the canvas only
 * draws and forwards pointer events.
 */

import { resolveRowEnds, sideMidpoint, storedRowEnds } from '../../../shared/svg/rowEnds.js';
import { placeFromOf } from '../../../shared/svg/placeRange.js';
import { ensureAllLayers } from '../../../shared/svg/layers.js';
import {
  centreLine,
  findOverlaps,
  parse,
  publicView,
  serialize,
} from '../../../shared/svg/index.js';
import { attributeNames, walkElements } from '../../../shared/svg/xml.js';
import { api, ApiError, mapPath } from '../api.js';
import { t } from '../../shared/i18n/index.js';
import { createHistory } from '../core/commands.js';
import { clampZoom } from '../core/viewport.js';
import { createAutosave } from '../core/autosave.js';
import { nearestPointWithin, snapPoint } from '../core/snap.js';
import {
  detectRoadFromPatch,
  detectRowBlockFromPatch,
  findNearestInkSnap,
  rgbaToGray,
} from '../core/backgroundInk.js';
import { getPathPoints } from '../core/geometry.js';
import {
  estimateGraveCount,
  dividerCandidates,
  fitGraveRow,
  rowDetectCorners,
  rowFrame,
  runsAgainstAxis,
  straightenGray,
  widthsFromLines,
} from '../core/graveRectDetect.js';
import { findRowCorners } from '../core/cornerFinder.js';
import { createAiMapping } from './aiMapping.js';
import {
  defaultCurve,
  formatRoadCenterline,
  formatRoadSurfacePath,
  parseRoadEdgeCurves,
  parseRoadProfile,
  roadBoundaryPoints,
  serializeRoadEdgeCurves,
  serializeRoadProfile,
} from '../core/roadGeometry.js';
import {
  defaultCurve as defaultShapeCurve,
  formatClosedShapePath,
  getClosedShapePoints,
  isCurvedShape,
  parseCurveEdges,
} from '../../../shared/svg/curves.js';
import {
  assignSectionContentsCommand,
  longestEdgePair,
  migrateLegacySplitRowsCommand,
  setEntryEdgeCommand,
  setHeadstoneEdgeCommand,
  setGraveStartEdgeCommand,
} from '../core/lineOps.js';
import {
  addBackgroundItemCommand,
  convertPathToPolygonCommand,
  createSectionCommand,
  deleteVertexCommand,
  formatPoints,
  getPoints,
  insertVertexCommand,
  listBackgroundItems,
  moveElementCommand,
  moveElementsCommand,
  moveVertexCommand,
  removeBackgroundItemCommand,
  removeElementCommand,
  setCurveEdgeCommand,
  reorderBackgroundItemCommand,
  resolve,
  setAttributesCommand,
  snapNearbyCornersCommand,
  updateBackgroundItemCommand,
  splitRoadAtCenterPointCommand,
  DEFAULT_CONVERT_TOLERANCE,
} from '../core/editOps.js';
import { calculateScale, setMetersPerUnit, resetScale } from '../core/scaleOps.js';
import { setNorthBearing, resetNorth, getCardinal } from '../core/northOps.js';
import {
  getGpsOrigin,
  setGpsOrigin,
  resetGpsOrigin,
  formatGPS,
  requestDeviceGPS,
  parseGPS,
} from '../core/gpsOps.js';
import {
  getGraveLayout,
  generateGravesForRow,
  loadGraveWidthsFromRow,
  moveGraveDivider,
} from '../core/graveOps.js';
import { calculateCascadingUpdates } from '../core/rowCascadeOps.js';
import { createCanvas, parseForCanvas } from './canvas.js';
import { createCollaborativeIndicator, highlightUserElement } from './collaborativeIndicators.js';
import {
  keepMineMerge,
  mergeOthersIntoDocument,
  moveOwnNewNumbers,
  otherAddedIds,
  serverMapDecision,
} from './collaborationSync.js';
import { createUserProfile } from '../userProfile.js';
import { createSpatialSelection } from './spatialSelection.js';
import { createExportDialog } from './exportDialog.js';
import { createImportDialog, showImportDialog } from './importDialog.js';
import { createConflictResolver, showConflictResolver } from './mergeConflictResolver.js';
import {
  createRowFeaturePanels,
  FEATURE_TOOL_KINDS,
  MAX_GRAVES_PER_ROW,
} from './rowFeaturePanels.js';
import { fitBox, toScreen } from '../core/viewport.js';
import { initializeDrawers, markPanelsAsDrawers } from './drawer.js';
import './rowModes.css';
import {
  applyPreviewLineStyles,
  applyPreviewPresentation,
  buildSectionNumberGroup,
  collectPreviewCategories,
  createPreviewState,
  PREVIEW_TEXTURES,
} from './previewPresentation.js';

const GEOMETRY_TAGS = new Set(['polygon', 'polyline', 'path', 'circle']);
const LAYER_ORDER = [
  'background',
  'sections',
  'roads',
  'pathways',
  'rows',
  'lines', // legacy
  'graves',
  'buildings',
  'trees',
  'statues',
  'areas',
  'paths', // legacy
  'notes',
];
const CLOSE_RADIUS_PX = 10;
const NOTE_POLYGON_KINDS = new Set([
  'line',
  'row',
  'section',
  'building',
  'area',
  'note',
  'tree',
  'statue',
  'waterSource',
  'trashCan',
  'infoScreen',
]);

/** @param {string} tag @param {Record<string, string>} [attrs] @param {(string|Node)[]} [children] */
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  for (const c of children) node.append(c);
  return node;
}

/** Combines several commands into one undo step. */
function composite(label, commands) {
  return {
    label,
    do(doc) {
      for (const c of commands) c.do(doc);
    },
    undo(doc) {
      for (const c of [...commands].reverse()) c.undo(doc);
    },
  };
}

function setRoadGeometryCommand(doc, ref, { points, profile, curves }, label, mergeKey) {
  const element = resolve(doc, ref);
  if (!element) throw new Error(`element not found: ${ref}`);
  if (!points || points.length < 2) throw new Error('a road needs at least 2 center points');
  const names = [
    'd',
    'data-road-profile',
    'data-road-edge-curves',
    'data-road-width-left',
    'data-road-width-right',
  ];
  const previous = Object.fromEntries(
    names.map((name) => [name, element.hasAttribute(name) ? element.getAttribute(name) : null]),
  );
  const next = {
    d: formatRoadCenterline(points),
    'data-road-profile': serializeRoadProfile(profile),
    'data-road-edge-curves': serializeRoadEdgeCurves(curves),
    'data-road-width-left': String(profile[0]?.left ?? 4),
    'data-road-width-right': String(profile[0]?.right ?? 4),
  };
  const apply = (values) => (target) => {
    const node = resolve(target, ref);
    if (!node) return;
    for (const [name, value] of Object.entries(values)) {
      if (value === null) node.removeAttribute(name);
      else node.setAttribute(name, value);
    }
  };
  return { label, mergeKey, do: apply(next), undo: apply(previous) };
}

/**
 * Mounts the editor into `container`.
 * @param {HTMLElement} container
 * @param {{ tenant: string, graveyard: string, rights: string[], navigate: (h: string) => void, signal: AbortSignal }} ctx
 * @returns {() => void} cleanup
 */
/**
 * The tool hot keys. The key handler, the toolbar letters and the tooltips all read this table,
 * so they cannot drift apart. Tools that are not listed have no key.
 */
const TOOL_KEYS = {
  select: 'V',
  section: 'S',
  line: 'G',
  road: 'R',
  feature: 'F',
  wand: 'W',
};

/** The tool that a typed letter selects, or null. */
function toolForKey(key) {
  const letter = key.toUpperCase();
  return Object.keys(TOOL_KEYS).find((tool) => TOOL_KEYS[tool] === letter) ?? null;
}

/** Shortcut shown beside a button on mouse screens; hidden from screen readers and on touch. */
function keyHint(text) {
  const fine =
    typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches;
  return fine ? el('span', { class: 'tool-key', 'aria-hidden': 'true', text }) : null;
}

/** Shift+S saves a local draft (a file download). It is not a tool, so it is not in TOOL_KEYS. */
const LOCAL_DRAFT_KEY = 'S';
const LOCAL_DRAFT_HINT = 'Shift+S';

/** Save-draft shortcut as shown to the user: Cmd on Apple devices, Ctrl elsewhere. */
const SAVE_DRAFT_HINT =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '')
    ? '⌘S'
    : 'Ctrl+S';

/** A tool button: its label, a tooltip with the hot key, and the key shown as a letter on mouse screens. */
function toolButton(tool, label, attrs = {}) {
  const key = TOOL_KEYS[tool];
  return el(
    'button',
    {
      type: 'button',
      'data-tool': tool,
      title: key ? `${label} (${key})` : label,
      text: label,
      ...attrs,
    },
    key ? [keyHint(key)].filter(Boolean) : [],
  );
}

export function mountEditor(container, ctx) {
  const base = mapPath(ctx.tenant, ctx.graveyard);
  /** Key for this map's unfinished drawing in localStorage. */
  const draftStorageKey = `sigma-draft:${base}`;
  /** False until restoreStoredDraft has run for this editor. */
  let draftRestored = false;
  const canRight = (r) => ctx.rights.includes(r) || ctx.rights.includes('admin');
  const canWrite = canRight('map');

  const history = createHistory();
  /** @type {any} */ let doc = null;
  let docRevision = 0;
  let lastBgSig = null;
  let snapCache = null;
  let autosave = null;
  const state = {
    tool: 'select',
    selection: /** @type {string | null} */ (null),
    vertex: /** @type {number | null} */ (null),
    selectedHandle:
      /** @type {{kind:string,id:string,index?:number,side?:string,segment?:number,control?:number}|null} */ (
        null
      ),
    draft: /** @type {{ x: number, y: number }[] | null} */ (null),
    pointer: { x: 0, y: 0 },
    snap: { vertices: true, edges: true, grid: false, ink: false, gridSize: 1 },
    visible: /** @type {Record<string, boolean>} */ ({}),
    /** Edit lock: blocks drawing, editing and selecting on a layer. Off by default. */
    locked: /** @type {Set<string>} */ (new Set()),
    /** Move lock: blocks dragging and moving on a layer; selection still works. On by default. */
    moveLocked: /** @type {Set<string>} */ (new Set(LAYER_ORDER)),
    validation: { errors: [], warnings: [] },
    bgAssets: /** @type {Map<string, { w: number, h: number }>} */ (new Map()),
    bgTilesets:
      /** @type {Map<string, { id: string, name: string, w: number, h: number, tiles: Array<{ x: number, y: number, width: number, height: number, asset: string }> }>} */ (
        new Map()
      ),
    activeBg: /** @type {string | null | undefined} */ (undefined),
    drag: /** @type {null | { kind: string, id?: string, index?: number, last?: {x:number,y:number}, start?: any }} */ (
      null
    ),
    spaceDown: false,
    message: '',
    featureKind: 'building',
    draftClosed: false,
    snapThreshold: 15,
    pendingPoint: /** @type {{ x: number, y: number } | null} */ (null),
    pendingGrave: /** @type {{ x: number, y: number } | null} */ (null),
    wandProposal:
      /** @type {{ isPair: boolean, graveCount: number, road?: boolean, left?: number, right?: number, confidence?: number, profile?: any[] } | null} */ (
        null
      ),
    groupMoveSections: false,
    features: /** @type {any[]} */ ([]),
    focusedSection: /** @type {string | null} */ (null),
    selectedRow: /** @type {string | null} */ (null),
    graves: /** @type {any[]} */ ([]),
    // Multi-user editing: track who last edited the working copy
    lastEditedBy: /** @type {string | null} */ (null),
    lastEditedName: /** @type {string | null} */ (null),
    lastEditedPictureUrl: /** @type {string | null} */ (null),
    lastEditedAt: /** @type {Date | null} */ (null),
    workingBaseSvg: /** @type {string | null} */ (null),
  };

  function roadLayerForKind(kind) {
    return kind === 'pathway' ? 'pathways' : 'roads';
  }

  function isRoadEditable(kind) {
    return canWrite && !state.locked.has(roadLayerForKind(kind));
  }

  /** The background may be moved or scaled only when it is neither edit-locked nor move-locked. */
  function canMoveBackground() {
    return canWrite && !state.locked.has('background') && !state.moveLocked.has('background');
  }

  /** Placement change for a background item; the shared op refuses it while move-locked. */
  function bgPlacementCommand(doc, id, changes, mergeKey) {
    return updateBackgroundItemCommand(doc, id, changes, mergeKey, {
      moveLocked: state.moveLocked.has('background'),
    });
  }

  // Throttle overlay rendering during drag operations to maintain smooth performance
  let overlayRenderScheduled = false;
  function scheduleOverlayRender() {
    if (!overlayRenderScheduled) {
      overlayRenderScheduled = true;
      requestAnimationFrame(() => {
        renderOverlay();
        overlayRenderScheduled = false;
      });
    }
  }

  const panels = createRowFeaturePanels({
    doc: () => doc,
    setTool: (tool) => setTool(tool),
    hasBackground: () => Boolean(activeBgTarget()),
    estimateGraves: (points, rowEl) => estimateGravesForPoints(points, rowEl),
    detectGraves: (rowId, points, count) => detectGravesForRow(rowId, points, count),
    base,
    tool: () => state.tool,
    featureKind: () => state.featureKind,
    draft: () => state.draft,
    pendingPoint: () => state.pendingPoint,
    pendingGrave: () => state.pendingGrave,
    wandProposal: () => state.wandProposal,
    features: () => state.features,
    commit,
    canWrite,
    canEditRoad: (kind) => isRoadEditable(kind),
    refreshFeatures,
    afterChange,
    showBanner,
  });

  /** Reloads the features list (rows with photos) and redraws the panels. */
  async function refreshFeatures() {
    const res = await api(`${base}features`, { signal: ctx.signal });
    state.features = res.features ?? [];
    renderPanels();
  }

  /** Clears drafts and selects `selection` (when given), then redraws. */
  function afterChange({ selection, clearDraft } = {}) {
    if (clearDraft) {
      state.draft = null;
      state.draftClosed = false;
      state.pendingPoint = null;
      state.pendingGrave = null;
      state.wandProposal = null;
    }
    if (selection !== undefined) {
      state.selection = selection;
      state.vertex = null;
      const selected = selection ? resolve(doc, selection) : null;
      state.selectedRow = ['line', 'row'].includes(selected?.getAttribute('data-kind'))
        ? selection
        : null;
      if (state.selectedRow) renderGraves();
      else state.graves = [];
    }
    render();
    renderPanels();
  }

  // Layout.
  const toolbar = el('div', { class: 'toolbar', role: 'toolbar' });
  const left = el('aside', { class: 'panel', 'aria-label': t('layers') });
  const stage = el('div', { class: 'stage' });
  const right = el('aside', { class: 'panel', 'aria-label': t('selected') });
  const status = el('div', { class: 'statusbar', role: 'status', 'aria-live': 'polite' });
  const banner = el('div', { class: 'banner', hidden: '', role: 'status' });
  const multiUserWarning = el('div', { class: 'multi-user-warning', hidden: '', role: 'alert' });
  const editorBody = el('div', { class: 'editor-body' }, [left, stage, right]);
  const root = el('div', { class: 'editor' }, [
    toolbar,
    banner,
    multiUserWarning,
    editorBody,
    status,
  ]);
  container.append(root);

  const canvas = createCanvas(stage, {
    onPointerDown: onDown,
    onPointerMove: onMove,
    onPointerUp: onUp,
    onPointerCancel: onCancel,
    shouldCapture: (e) => (state.tool === 'wand' || state.tool === 'aiarea') && e.button === 0,
    shouldPan: (e, _v, target) => {
      if (aiMapping.isReviewing() && state.tool !== 'aiarea') {
        return !target?.closest?.('[data-ai-handle], [data-handle]');
      }
      if (e.pointerType === 'touch' || state.tool !== 'select') return false;
      if (target?.closest?.('[data-handle], [data-role="bg-scale"]')) return false;
      if (target?.closest?.('[data-role="bg"]') && !state.locked.has('background')) return false;
      const hit = target?.closest?.('[id]');
      const layer = hit?.closest?.('g[data-layer]')?.getAttribute('data-layer');
      if (
        hit &&
        layer &&
        GEOMETRY_TAGS.has(hit.nodeName) &&
        !state.locked.has(layer) &&
        isElementVisible(hit)
      ) {
        return false;
      }
      return true;
    },
    onViewChange: () => {
      updateStatus();
      positionFloatingRowForm();
    },
  });
  // AI row suggestions: the panel, the area tool and the dashed overlay (see aiMapping.js).
  const aiMapping = createAiMapping({
    base,
    canWrite,
    stage,
    signal: ctx.signal,
    doc: () => doc,
    tool: () => state.tool,
    setTool: (tool) => setTool(tool),
    activeTarget: () => activeBgTarget(),
    samplePatchAsync: (v, half) => samplePatchAsync(v, half),
    rowCandidates: (points, axis) => rowCandidates(points, axis),
    commit: (command) => commit(command),
    requestRender: () => scheduleOverlayRender(),
    zoom: () => canvas.viewport.zoom,
    // Frames a box of map units on the canvas (the next or previous suggestion).
    frame: (box) => canvas.setViewport(fitBox(canvas.viewport, box)),
    fitBox: (box, avoidRect) => {
      const vp = canvas.viewport;
      const sr = stage.getBoundingClientRect();
      let area = { left: 0, top: 0, width: vp.width, height: vp.height };
      if (avoidRect && sr.width > 0 && sr.height > 0) {
        const relLeft = avoidRect.left - sr.left;
        const relTop = avoidRect.top - sr.top;
        const leftW = relLeft > 120 ? Math.min(vp.width, relLeft) : 0;
        const topH = relTop > 120 ? Math.min(vp.height, relTop) : 0;
        if (leftW * vp.height >= vp.width * topH && leftW > 0) {
          area = { left: 0, top: 0, width: leftW, height: vp.height };
        } else if (topH > 0) {
          area = { left: 0, top: 0, width: vp.width, height: topH };
        }
      }
      const w = Math.max(1, box.maxX - box.minX);
      const h = Math.max(1, box.maxY - box.minY);
      const availW = Math.max(40, area.width - 64);
      const availH = Math.max(40, area.height - 64);
      const zoom = clampZoom(Math.min(availW / w, availH / h));
      const cx = (box.minX + box.maxX) / 2;
      const cy = (box.minY + box.maxY) / 2;
      canvas.setViewport({
        zoom,
        panX: area.left + area.width / 2 - cx * zoom,
        panY: area.top + area.height / 2 - cy * zoom,
      });
    },
  });
  const floatingRowForm = el('div', {
    class: 'floating-row-form',
    hidden: '',
  });
  const mapZoomControls = el('div', { class: 'map-zoom-controls' }, [
    el('button', {
      type: 'button',
      text: '−',
      'aria-label': t('zoomOut'),
      title: t('zoomOut'),
      onclick: () => canvas.setZoom(canvas.viewport.zoom / 1.25),
    }),
    el('button', {
      type: 'button',
      text: '+',
      'aria-label': t('zoomIn'),
      title: t('zoomIn'),
      onclick: () => canvas.setZoom(canvas.viewport.zoom * 1.25),
    }),
    el('button', {
      type: 'button',
      text: '⛶',
      'aria-label': t('zoomFit'),
      title: t('zoomFit'),
      onclick: () => fitAll(),
    }),
  ]);
  stage.append(floatingRowForm, mapZoomControls);

  // State for area-based export selection and import dialogs
  let currentExportDialog = null;
  let currentImportDialog = null;

  async function initializeSpatialSelection() {
    const svg = stage.querySelector('svg');
    if (!svg) return;

    createSpatialSelection(svg, {
      exportDialog: currentExportDialog,
      onSelectionChange: (_selection) => {
        collaborativeIndicator.setAction(
          _selection ? `Editing ${_selection}` : `Tool: ${state.tool}`,
        );
      },
    });
  }

  // Initialize drawer functionality
  markPanelsAsDrawers(left, right);
  const drawers = initializeDrawers({
    toolbar,
    editorBody,
    leftPanel: left,
    rightPanel: right,
    tenant: ctx.tenant,
    graveyardId: ctx.graveyard,
  });

  // Initialize collaborative indicators (Phase 2e)
  const collaborativeIndicator = createCollaborativeIndicator(ctx.tenant, ctx.graveyard);
  document.body.append(collaborativeIndicator);

  // Load the working copy.
  load().catch((err) => showBanner(err.message || t('loadFailed')));

  async function load() {
    setStatus(t('loading'));
    const data = await api(`${base}map/working`, { signal: ctx.signal });
    doc = parse(data.svg);
    ensureAllLayers(doc);
    state.workingBaseSvg = data.svg;
    history.clear();
    state.validation = data.validation ?? { errors: [], warnings: [] };
    state.lastEditedBy = data.updated_by ?? null;
    state.lastEditedName = data.updated_by_name ?? null;
    state.lastEditedPictureUrl = data.updated_by_picture_url ?? null;
    state.lastEditedPictureUrl = data.updated_by_picture_url ?? null;
    state.lastEditedAt = data.updated_at ? new Date(data.updated_at) : null;
    for (const layer of LAYER_ORDER) state.visible[layer] = true;
    for (const layer of doc.documentElement.childNodes) {
      if (layer.nodeType === 1 && layer.getAttribute('data-layer')) {
        const kind = layer.getAttribute('data-layer');
        state.visible[kind] = layer.getAttribute('data-visible-default') !== 'false';
      }
    }
    autosave?.dispose();
    autosave = createAutosave({
      lockVersion: data.lock_version,
      save: saveWorking,
      onChange: () => {
        updateStatus();
        collaborativeIndicator.setSyncStatus(
          {
            clean: 'Synchronized',
            dirty: 'Local changes',
            saving: 'Saving',
            conflict: 'Conflict',
            error: 'Offline / save error',
          }[autosave.status] ?? 'Synchronizing',
        );
      },
    });
    state.bgAssets.clear();
    state.bgTilesets.clear();
    state.activeBg = undefined;
    await refreshFeatures().catch(() => {});
    await loadBackgroundImage();
    const vb = (doc.documentElement.getAttribute('viewBox') ?? '0 0 1000 1000')
      .split(/\s+/)
      .map(Number);
    canvas.fit({ minX: vb[0], minY: vb[1], maxX: vb[0] + vb[2], maxY: vb[1] + vb[3] });
    // Before the first render, which would clear the stored drawing.
    restoreStoredDraft();
    render();
    renderPanels();
    updateMultiUserWarning();
    setStatus('');

    // Initialize spatial selection after canvas is populated
    await initializeSpatialSelection();
  }

  // True while a save request is in flight. A sync that arrives meanwhile waits for it.
  let saveInFlight = false;
  let syncAfterSave = false;

  /**
   * Merges what others saved into the live document, in place, so the undo steps
   * that hold its nodes stay valid. Returns 'merged', or 'conflict' when nothing
   * changed: either the merge found a conflict, or it failed and the document was
   * restored to its state before the merge (undo history cleared).
   */
  function mergeOthersInPlace(acknowledgedSvg, remoteSvg, ownBaseSvg = acknowledgedSvg) {
    // Taken before the merge, so a failed merge can give back this editor's unsaved edits.
    const before = serialize(doc);
    // This editor's new elements: those not in the base it had before its own change.
    const ownBaseIds = new Set(
      [...walkElements(parse(ownBaseSvg).documentElement)].map((el) => el.getAttribute('id')),
    );
    const ownNewIds = [...walkElements(doc.documentElement)]
      .map((el) => el.getAttribute('id'))
      .filter((id) => id && !ownBaseIds.has(id));
    try {
      const result = mergeOthersIntoDocument(doc, { acknowledgedSvg, remoteSvg });
      if (result.conflicts.length > 0) {
        return { status: 'conflict', remoteIds: [], movedIds: [], rowMoves: [] };
      }
      // A row another editor added with the same number: this editor's new rows move.
      const otherNewIds = otherAddedIds(acknowledgedSvg, remoteSvg, ownNewIds);
      const moved = moveOwnNewNumbers(doc, { ownNewIds, otherNewIds });
      return {
        status: 'merged',
        remoteIds: result.remoteIds,
        movedIds: moved.changed,
        rowMoves: moved.rowMoves,
      };
    } catch (err) {
      console.error('Merging other editors\u2019 changes failed:', err);
      doc = parse(before);
      history.clear();
      render();
      renderPanels();
      return { status: 'conflict', remoteIds: [], movedIds: [], rowMoves: [] };
    }
  }

  /**
   * Tells this editor's user, and saves the moved numbers, after others' rows took their numbers.
   * Any moved element (a row, a road) is saved, but only a row gets the banner.
   */
  function noticeMovedRows(rowMoves, movedIds = []) {
    if (rowMoves.length === 0 && movedIds.length === 0) return;
    if (rowMoves.length > 0) {
      const first = rowMoves[0];
      showBanner(t('rowNumberMoved', { from: first.from, to: first.to }));
    }
    autosave?.markDirty();
  }

  async function saveWorking(lockVersion) {
    const baseSvg = state.workingBaseSvg ?? serialize(doc);
    const nextSvg = serialize(doc);
    saveInFlight = true;
    try {
      const res = await api(`${base}map/working`, {
        method: 'PUT',
        body: { svg: nextSvg, lock_version: lockVersion, base_svg: baseSvg },
        // No abort signal: a save started just before leaving the editor must
        // still reach the server.
      });
      state.validation = res.validation ?? { errors: [], warnings: [] };
      if (typeof res.svg === 'string') {
        if (state.drag) {
          // A gesture keeps the document. The base stays at the sent map, and the
          // next save or sync brings in what others saved.
          state.workingBaseSvg = nextSvg;
        } else {
          // Others' rows saved meanwhile are merged in, so the next save does not
          // count them as deleted.
          const result = mergeOthersInPlace(nextSvg, res.svg, baseSvg);
          if (result.status === 'conflict') {
            state.workingBaseSvg = nextSvg;
          } else {
            state.workingBaseSvg = res.svg;
            if (result.remoteIds.length > 0 || result.movedIds.length > 0) {
              ensureAllLayers(doc);
              render();
              renderPanels();
            }
            noticeMovedRows(result.rowMoves, result.movedIds);
          }
        }
      }
      renderValidation();
      return res;
    } finally {
      saveInFlight = false;
      if (syncAfterSave) {
        syncAfterSave = false;
        void syncFromServer();
      }
    }
  }

  async function saveDraftSnapshot(note = '') {
    const res = await api(`${base}map/draft`, {
      method: 'POST',
      body: { svg: serialize(doc), note },
      signal: ctx.signal,
    });
    return res;
  }

  function downloadLocalDraft() {
    if (!doc) return;
    const blob = new Blob([serialize(doc)], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${ctx.graveyard}-local-draft-${new Date().toISOString().slice(0, 10)}.svg`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    showBanner(t('draftSavedLocal'));
  }

  function apiIssueText(err) {
    const violations = err?.details?.violations;
    if (Array.isArray(violations) && violations.length > 0) {
      return violations
        .map((v, index) => {
          if (typeof v === 'string') return `${index + 1}. ${v}`;
          const name = v?.name ?? v?.tagName ?? v?.kind ?? v?.type ?? 'item';
          const attribute = v?.attribute ? `.${v.attribute}` : '';
          const detail = v?.message ? `: ${v.message}` : '';
          return `${index + 1}. ${name}${attribute}${detail}`;
        })
        .join('\n');
    }
    return '';
  }

  // Commands.

  /** @param {any} command @param {{ rerender?: boolean, mergeSync?: string | string[], mergeSyncBg?: string, skipPanels?: boolean }} [opts] */
  function commit(command, opts = {}) {
    if (!canWrite) return;
    history.execute(command, doc);
    docRevision++;
    autosave.markDirty();
    if (opts.mergeSync) syncElement(opts.mergeSync);
    else if (opts.mergeSyncBg) syncBackgroundItem(opts.mergeSyncBg);
    else render();
    if (state.selectedRow) renderGraves();
    if (!opts.skipPanels) renderPanels();
  }

  /**
   * Commit a command with cascading updates for row changes.
   * When a row's vertices or position change, automatically update adjacent rows.
   */
  function commitWithCascade(command, elementId, opts = {}) {
    if (!canWrite) return;
    history.execute(command, doc);
    docRevision++;
    autosave.markDirty();

    // Check if this is a row edit and calculate cascading updates
    const element = resolve(doc, elementId);
    const isRow = element && element.getAttribute('data-line');

    if (isRow) {
      const cascades = calculateCascadingUpdates(doc, elementId, []);
      cascades.forEach((cascade) => {
        history.execute(cascade.command, doc);
      });
    }

    if (opts.mergeSync) syncElement(opts.mergeSync);
    else if (opts.mergeSyncBg) syncBackgroundItem(opts.mergeSyncBg);
    else render();
    if (isRow && elementId === state.selectedRow) {
      renderGraves();
      renderOverlay();
    }
    if (!opts.skipPanels) renderPanels();
  }

  function undo() {
    if (history.undo(doc)) {
      docRevision++;
      autosave.markDirty();
      if (state.selectedRow) renderGraves();
      render();
      renderPanels();
    }
  }
  function redo() {
    if (history.redo(doc)) {
      docRevision++;
      autosave.markDirty();
      if (state.selectedRow) renderGraves();
      render();
      renderPanels();
    }
  }

  // Rendering.

  function backgroundSignature() {
    if (state.visible.background === false) return 'hidden';
    const items = listBackgroundItems(doc);
    const active = activeBackgroundItem();
    const locked = state.locked.has('background') ? '1' : '0';
    return `${locked}|${active?.id ?? ''}|${canvas.viewport.zoom}|${items
      .map(
        (i) =>
          `${i.id}:${i.visible}:${i.dx}:${i.dy}:${i.scale}:${i.opacity}:${i.asset ?? ''}:${i.tileset ?? ''}`,
      )
      .join(';')}`;
  }

  function toSvgDomNode(xmlNode) {
    const elNode = document.createElementNS('http://www.w3.org/2000/svg', xmlNode.nodeName);
    for (const name of attributeNames(xmlNode)) {
      elNode.setAttribute(name, xmlNode.getAttribute(name));
    }
    for (const ch of xmlNode.childNodes) {
      if (ch.nodeType === 1) elNode.append(toSvgDomNode(ch));
      else if (ch.nodeType === 3 && ch.nodeValue)
        elNode.append(document.createTextNode(ch.nodeValue));
    }
    return elNode;
  }

  /** Full redraw of layers and overlay from the document. */
  function render() {
    if (!doc) return;
    const bgSig = backgroundSignature();
    if (bgSig !== lastBgSig) {
      canvas.background.replaceChildren();
      drawBackground();
      lastBgSig = bgSig;
    }
    canvas.layers.replaceChildren();
    for (const layer of doc.documentElement.childNodes) {
      if (layer.nodeType !== 1 || !layer.getAttribute('data-layer')) continue;
      const kind = layer.getAttribute('data-layer');
      if (kind === 'background' || kind === 'graves') continue;
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('data-layer', kind);
      if (state.visible[kind] === false) g.setAttribute('display', 'none');
      if (state.locked.has(kind)) g.setAttribute('class', 'locked');
      // The selected element is drawn last so it sits on top of its layer.
      // This only changes the editor view; the saved order is untouched.
      const children = [...layer.childNodes].filter((child) => child.nodeType === 1);
      const selected = children.filter((child) => child.getAttribute('id') === state.selection);
      for (const child of [...children.filter((c) => !selected.includes(c)), ...selected]) {
        g.append(toSvgDomNode(child));
      }
      canvas.layers.append(g);
    }
    markSelection();
    renderOverlay();
    syncStoredDraft();
  }

  /**
   * Keeps an unfinished drawing (a road or section still being clicked out)
   * in localStorage, so leaving the page does not lose it. Cleared when the
   * drawing is finished or dropped.
   */
  function syncStoredDraft() {
    // Until the stored drawing has been read back, an empty draft is not the
    // user's decision: a render during loading would otherwise delete it.
    if (!doc || !draftRestored) return;
    try {
      if (canWrite && state.draft && state.draft.length > 0) {
        localStorage.setItem(
          draftStorageKey,
          JSON.stringify({
            tool: state.tool,
            featureKind: state.featureKind,
            closed: Boolean(state.draftClosed),
            points: state.draft.map((p) => ({ x: p.x, y: p.y })),
            savedAt: Date.now(),
          }),
        );
      } else {
        localStorage.removeItem(draftStorageKey);
      }
    } catch {
      // Storage full or blocked: the drawing stays in memory only.
    }
  }

  /** Brings back an unfinished drawing saved by syncStoredDraft. */
  function restoreStoredDraft() {
    draftRestored = true;
    if (!canWrite) return;
    let stored = null;
    try {
      stored = JSON.parse(localStorage.getItem(draftStorageKey) || 'null');
    } catch {
      stored = null;
    }
    if (!stored || !Array.isArray(stored.points) || stored.points.length === 0) return;
    const points = stored.points.filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y));
    if (points.length === 0) return;
    state.tool = stored.tool ?? 'select';
    if (stored.featureKind) state.featureKind = stored.featureKind;
    state.draft = points.map((p) => ({ x: p.x, y: p.y }));
    state.draftClosed = Boolean(stored.closed);
    showBanner(t('draftRestored'));
    renderToolbar();
    render();
    renderPanels();
  }

  /** Updates one or more elements' attributes in place, for smooth dragging. */
  function syncElement(ids) {
    const list = Array.isArray(ids) ? ids : [ids];
    for (const id of list) {
      const docEl = resolve(doc, id);
      const shown = canvas.layers.querySelector(`[id="${CSS.escape(id)}"]`);
      if (!docEl || !shown) return render();
      for (const name of attributeNames(docEl)) shown.setAttribute(name, docEl.getAttribute(name));
    }
    renderOverlay();
  }

  /** Updates a background element's position/scale in place during drag. */
  function syncBackgroundItem(bgId) {
    const item = listBackgroundItems(doc).find((b) => b.id === bgId);
    const dims = item ? bgDimensions(item) : null;
    const node = canvas.background.querySelector(
      `[data-role="bg"][data-bg-id="${CSS.escape(bgId)}"]`,
    );
    if (!item || !dims || !node) return render();
    if (dims.tiles) {
      node.setAttribute('transform', `translate(${item.dx} ${item.dy}) scale(${item.scale})`);
    } else {
      node.setAttribute('x', String(item.dx));
      node.setAttribute('y', String(item.dy));
      node.setAttribute('width', String(dims.w * item.scale));
      node.setAttribute('height', String(dims.h * item.scale));
    }
    const handle = canvas.background.querySelector(
      `[data-role="bg-scale"][data-bg-id="${CSS.escape(bgId)}"]`,
    );
    if (handle) {
      const hx = item.dx + dims.w * item.scale;
      const hy = item.dy + dims.h * item.scale;
      const z = canvas.viewport.zoom;
      handle.setAttribute('x', String(hx - 6 / z));
      handle.setAttribute('y', String(hy - 6 / z));
    }
    lastBgSig = backgroundSignature();
  }

  function markSelection() {
    for (const n of canvas.layers.querySelectorAll('.sel')) n.classList.remove('sel');
    if (state.selection) {
      canvas.layers.querySelector(`[id="${CSS.escape(state.selection)}"]`)?.classList.add('sel');
    }
  }

  function activeBackgroundItem() {
    const items = listBackgroundItems(doc);
    if (items.length === 0) return null;
    if (state.activeBg === undefined) return items[0];
    return items.find((item) => item.id === state.activeBg) ?? items[0];
  }

  function bgDimensions(item) {
    if (item.tileset) {
      const ts = state.bgTilesets.get(item.tileset);
      return ts ? { w: ts.w, h: ts.h, tiles: ts.tiles } : null;
    }
    if (item.asset) {
      const a = state.bgAssets.get(item.asset);
      return a ? { w: a.w, h: a.h, tiles: null } : null;
    }
    return null;
  }

  /** Background images and tilesets, placed by data-dx/dy/scale and drawn at data-opacity. */
  function drawBackground() {
    if (state.visible.background === false) return;
    const NS = 'http://www.w3.org/2000/svg';
    const items = listBackgroundItems(doc);
    const active = activeBackgroundItem();
    for (const item of items) {
      if (!item.visible) continue;
      const dims = bgDimensions(item);
      if (!dims) continue;
      const bgIdAttr = item.id ?? '';
      if (dims.tiles) {
        const group = document.createElementNS(NS, 'g');
        group.setAttribute('transform', `translate(${item.dx} ${item.dy}) scale(${item.scale})`);
        group.setAttribute('opacity', String(item.opacity));
        group.setAttribute('data-role', 'bg');
        group.setAttribute('data-bg-id', bgIdAttr);
        for (const tile of dims.tiles) {
          const img = document.createElementNS(NS, 'image');
          img.setAttribute('href', assetUrl(tile.asset));
          img.setAttribute('x', String(tile.x));
          img.setAttribute('y', String(tile.y));
          img.setAttribute('width', String(tile.width));
          img.setAttribute('height', String(tile.height));
          img.setAttribute('preserveAspectRatio', 'none');
          group.append(img);
        }
        canvas.background.append(group);
      } else if (item.asset) {
        const img = document.createElementNS(NS, 'image');
        img.setAttribute('href', assetUrl(item.asset));
        img.setAttribute('x', String(item.dx));
        img.setAttribute('y', String(item.dy));
        img.setAttribute('width', String(dims.w * item.scale));
        img.setAttribute('height', String(dims.h * item.scale));
        img.setAttribute('opacity', String(item.opacity));
        img.setAttribute('data-role', 'bg');
        img.setAttribute('data-bg-id', bgIdAttr);
        img.setAttribute('preserveAspectRatio', 'none');
        canvas.background.append(img);
      }

      if (active && active.id === item.id && !state.locked.has('background')) {
        const corner = document.createElementNS(NS, 'rect');
        const hx = item.dx + dims.w * item.scale;
        const hy = item.dy + dims.h * item.scale;
        corner.setAttribute('x', String(hx - 6 / canvas.viewport.zoom));
        corner.setAttribute('y', String(hy - 6 / canvas.viewport.zoom));
        corner.setAttribute('width', String(12 / canvas.viewport.zoom));
        corner.setAttribute('height', String(12 / canvas.viewport.zoom));
        corner.setAttribute('class', 'bg-handle');
        corner.setAttribute('data-role', 'bg-scale');
        corner.setAttribute('data-bg-id', bgIdAttr);
        canvas.background.append(corner);
      }
    }
  }

  function renderOverlay() {
    canvas.overlay.replaceChildren();
    const z = canvas.viewport.zoom;
    const NS = 'http://www.w3.org/2000/svg';
    if (doc) {
      for (const node of walkElements(doc.documentElement)) {
        if (!['line', 'row'].includes(node.getAttribute('data-kind'))) continue;
        const pts = getPoints(node);
        if (pts.length < 3) continue;
        const centroid = {
          x: pts.reduce((sum, point) => sum + point.x, 0) / pts.length,
          y: pts.reduce((sum, point) => sum + point.y, 0) / pts.length,
        };
        const label = document.createElementNS(NS, 'text');
        label.setAttribute('x', String(centroid.x));
        label.setAttribute('y', String(centroid.y));
        label.setAttribute('class', 'row-number-label');
        label.setAttribute('font-size', String(11 / z));
        label.textContent =
          node.getAttribute('data-line-label') ?? node.getAttribute('data-line') ?? '';
        canvas.overlay.append(label);
      }
      for (const node of walkElements(doc.documentElement)) {
        const kind = node.getAttribute('data-kind');
        if (kind !== 'road' && kind !== 'pathway') continue;
        const points = getPathPoints(node);
        if (points.length < 2) continue;
        const profile = parseRoadProfile(node, points);
        const boundaries = roadBoundaryPoints(points, profile, 4);
        const edgeCurves = parseRoadEdgeCurves(node, points.length - 1);
        if (boundaries.left.length >= 2) {
          const surface = document.createElementNS(NS, 'path');
          surface.setAttribute('d', formatRoadSurfacePath(boundaries, edgeCurves));
          surface.setAttribute('class', 'road-surface');
          surface.setAttribute('fill', kind === 'road' ? '#b8a88a' : '#cbbfb0');
          surface.setAttribute('fill-opacity', '0.7');
          surface.setAttribute('stroke', kind === 'road' ? '#75684f' : '#8d8171');
          surface.setAttribute('stroke-width', String(1 / z));
          surface.setAttribute('vector-effect', 'non-scaling-stroke');
          surface.setAttribute('data-source-road', node.getAttribute('id') ?? '');
          surface.setAttribute('data-kind', kind);
          canvas.overlay.append(surface);
        }
        if (state.selection === node.getAttribute('id')) {
          const editableRoad = isRoadEditable(kind);
          if (editableRoad)
            points.forEach((point, index) => {
              const center = document.createElementNS(NS, 'circle');
              center.setAttribute('cx', String(point.x));
              center.setAttribute('cy', String(point.y));
              center.setAttribute('r', String(5 / z));
              center.setAttribute(
                'class',
                state.vertex === index
                  ? 'handle road-center-handle active'
                  : 'handle road-center-handle',
              );
              center.setAttribute('data-road-center-index', String(index));
              center.setAttribute('data-owner', node.getAttribute('id') ?? '');
              canvas.overlay.append(center);
              if (canWrite && index < points.length - 1) {
                const next = points[index + 1];
                const midpoint = {
                  x: (point.x + next.x) / 2,
                  y: (point.y + next.y) / 2,
                };
                const edge = document.createElementNS(NS, 'circle');
                edge.setAttribute('cx', String(midpoint.x));
                edge.setAttribute('cy', String(midpoint.y));
                edge.setAttribute('r', String(3 / z));
                edge.setAttribute('class', 'handle road-edge-midpoint');
                edge.setAttribute('data-road-edge-index', String(index));
                edge.setAttribute('data-owner', node.getAttribute('id') ?? '');
                edge.setAttribute('title', t('insertVertex'));
                canvas.overlay.append(edge);
              }
            });
          if (editableRoad)
            profile.forEach((p, index) => {
              for (const side of [
                { key: 'left', sign: 1 },
                { key: 'right', sign: -1 },
              ]) {
                const prev = points[Math.max(0, index - 1)];
                const next = points[Math.min(points.length - 1, index + 1)];
                const dx = next.x - prev.x;
                const dy = next.y - prev.y;
                const length = Math.hypot(dx, dy);
                if (!length) continue;
                const nx = -dy / length;
                const ny = dx / length;
                const handlePoint = {
                  x: p.x + nx * p[side.key] * side.sign,
                  y: p.y + ny * p[side.key] * side.sign,
                };
                const axis = document.createElementNS(NS, 'line');
                axis.setAttribute('x1', String(p.x));
                axis.setAttribute('y1', String(p.y));
                axis.setAttribute('x2', String(handlePoint.x));
                axis.setAttribute('y2', String(handlePoint.y));
                axis.setAttribute('class', 'road-width-axis');
                canvas.overlay.append(axis);
                const handle = document.createElementNS(NS, 'circle');
                handle.setAttribute('cx', String(handlePoint.x));
                handle.setAttribute('cy', String(handlePoint.y));
                handle.setAttribute('r', String(4 / z));
                handle.setAttribute('class', 'handle road-width-handle');
                handle.setAttribute('data-road-width-side', side.key);
                handle.setAttribute('data-road-index', String(index));
                handle.setAttribute('data-owner', node.getAttribute('id') ?? '');
                const selected =
                  state.selectedHandle?.kind === 'road-width' &&
                  state.selectedHandle.id === node.getAttribute('id') &&
                  state.selectedHandle.index === index &&
                  state.selectedHandle.side === side.key;
                if (selected) handle.setAttribute('class', 'handle road-width-handle is-selected');
                canvas.overlay.append(handle);
              }
            });
          if (editableRoad)
            for (const side of ['left', 'right']) {
              for (let index = 0; index < boundaries[side].length - 1; index++) {
                const curve =
                  edgeCurves[side][index] ??
                  defaultCurve(boundaries[side][index], boundaries[side][index + 1]);
                for (const [controlIndex, point] of [
                  [0, curve.c1],
                  [1, curve.c2],
                ]) {
                  const handle = document.createElementNS(NS, 'circle');
                  handle.setAttribute('cx', String(point.x));
                  handle.setAttribute('cy', String(point.y));
                  handle.setAttribute('r', String(3.5 / z));
                  handle.setAttribute('class', 'handle road-curve-handle');
                  handle.setAttribute('data-road-curve-side', side);
                  handle.setAttribute('data-road-curve-segment', String(index));
                  handle.setAttribute('data-road-curve-control', String(controlIndex));
                  handle.setAttribute('data-owner', node.getAttribute('id') ?? '');
                  const selected =
                    state.selectedHandle?.kind === 'road-curve' &&
                    state.selectedHandle.id === node.getAttribute('id') &&
                    state.selectedHandle.segment === index &&
                    state.selectedHandle.control === controlIndex &&
                    state.selectedHandle.side === side;
                  if (selected)
                    handle.setAttribute('class', 'handle road-curve-handle is-selected');
                  canvas.overlay.append(handle);
                }
              }
            }
        }
      }
    }
    for (const p of [state.pendingPoint, state.pendingGrave]) {
      if (!p) continue;
      const mark = document.createElementNS(NS, 'circle');
      mark.setAttribute('cx', String(p.x));
      mark.setAttribute('cy', String(p.y));
      mark.setAttribute('r', String(4 / z));
      mark.setAttribute('class', 'handle first');
      canvas.overlay.append(mark);
    }
    aiMapping.drawOverlay(canvas.overlay, canvas.viewport.zoom);
    if (state.draft && state.draft.length > 0) {
      const isClosedPoly =
        state.draftClosed &&
        !['road', 'pathway', 'roadwand'].includes(state.tool) &&
        !(state.tool === 'feature' && state.featureKind === 'path');
      const pts = state.draftClosed ? state.draft : [...state.draft, state.pointer];
      const shape = document.createElementNS(NS, isClosedPoly ? 'polygon' : 'polyline');
      shape.setAttribute('points', formatPoints(pts));
      shape.setAttribute('class', 'draft');
      canvas.overlay.append(shape);
      state.draft.forEach((p, i) => {
        const c = document.createElementNS(NS, 'circle');
        c.setAttribute('cx', String(p.x));
        c.setAttribute('cy', String(p.y));
        c.setAttribute('r', String(4 / z));
        c.setAttribute('class', i === 0 ? 'handle first' : 'handle');
        c.setAttribute('data-draft-index', String(i));
        c.style.cursor = 'move';
        canvas.overlay.append(c);
      });
    }
    const sel = state.selection ? resolve(doc, state.selection) : null;

    if (state.drag?.kind === 'vertex' && state.drag.id) {
      const draggedRow = resolve(doc, state.drag.id);
      if (draggedRow?.nodeName === 'polygon' && draggedRow.hasAttribute('data-line')) {
        const preview = document.createElementNS(NS, 'polygon');
        preview.setAttribute('points', draggedRow.getAttribute('points') ?? '');
        preview.setAttribute('class', 'dragged-row-preview');
        preview.setAttribute('pointer-events', 'none');
        canvas.overlay.append(preview);
      }
    }

    // Row edge guides are shown only while that row is active.
    if (doc) {
      for (const node of walkElements(doc.documentElement)) {
        if (
          node.getAttribute('data-kind') !== 'line' ||
          node.getAttribute('id') !== state.selectedRow
        )
          continue;
        const pts = getPoints(node);
        if (pts.length < 3) continue;

        // Default entry/headstone to longest edges
        const longEdges = longestEdgePair(pts);
        const entryEdgeIdx = Number(node.getAttribute('data-entry-edge') ?? longEdges.start);
        const headstonEdgeIdx = Number(node.getAttribute('data-headstone-edge') ?? longEdges.end);

        // Helper function to draw edge line
        const drawEdgeLine = (edgeIdx, strokeColor, label) => {
          const p1 = pts[edgeIdx];
          const p2 = pts[(edgeIdx + 1) % pts.length];
          if (p1 && p2) {
            const line = document.createElementNS(NS, 'line');
            line.setAttribute('x1', String(p1.x));
            line.setAttribute('y1', String(p1.y));
            line.setAttribute('x2', String(p2.x));
            line.setAttribute('y2', String(p2.y));
            line.setAttribute('stroke', strokeColor);
            line.setAttribute('stroke-width', String(2 / z));
            line.setAttribute('vector-effect', 'non-scaling-stroke');
            line.setAttribute('class', 'row-edge-line');
            line.setAttribute('title', label);
            canvas.overlay.append(line);
          }
        };
        const drawEdgeIcon = (edgeIdx, kind, label) => {
          const p1 = pts[edgeIdx];
          const p2 = pts[(edgeIdx + 1) % pts.length];
          if (!p1 || !p2) return;
          const midpoint = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
          const centroid = {
            x: pts.reduce((sum, p) => sum + p.x, 0) / pts.length,
            y: pts.reduce((sum, p) => sum + p.y, 0) / pts.length,
          };
          const outwardX = midpoint.x - centroid.x;
          const outwardY = midpoint.y - centroid.y;
          const outwardLength = Math.hypot(outwardX, outwardY);
          const distance = 18 / z;
          const edgeDx = p2.x - p1.x;
          const edgeDy = p2.y - p1.y;
          const edgeLength = Math.hypot(edgeDx, edgeDy);
          const tangentX = edgeLength ? edgeDx / edgeLength : 0;
          const tangentY = edgeLength ? edgeDy / edgeLength : 0;
          const kindOffset = kind === 'entry' ? -7 : 7;
          const icon = {
            x:
              midpoint.x +
              (outwardLength ? (outwardX / outwardLength) * distance : 0) +
              tangentX * kindOffset,
            y:
              midpoint.y +
              (outwardLength ? (outwardY / outwardLength) * distance : 0) +
              tangentY * kindOffset,
          };
          const g = document.createElementNS(NS, 'g');
          g.setAttribute('class', `row-edge-icon ${kind}`);
          g.setAttribute('transform', `translate(${icon.x} ${icon.y})`);
          g.setAttribute('title', label);
          g.setAttribute('data-owner', node.getAttribute('id') ?? '');
          g.setAttribute(
            kind === 'entry' ? 'data-entry-side' : 'data-headstone-side',
            String(edgeIdx),
          );
          g.style.cursor = 'pointer';

          const circle = document.createElementNS(NS, 'circle');
          circle.setAttribute('r', String(9 / z));
          circle.setAttribute('fill', kind === 'entry' ? '#22c55e' : '#f97316');
          circle.setAttribute('stroke', '#fff');
          circle.setAttribute('stroke-width', String(1.5 / z));
          const text = document.createElementNS(NS, 'text');
          text.setAttribute('text-anchor', 'middle');
          text.setAttribute('dominant-baseline', 'central');
          text.setAttribute('fill', '#fff');
          text.setAttribute('font-size', String(10 / z));
          text.setAttribute('font-weight', '700');
          text.textContent = kind === 'entry' ? 'E' : 'H';
          g.append(circle, text);
          canvas.overlay.append(g);
        };

        drawEdgeLine(entryEdgeIdx, '#22c55e', t('graveEntry'));
        drawEdgeLine(headstonEdgeIdx, '#f97316', t('graveHeadstone'));
        for (let edgeIdx = 0; edgeIdx < pts.length; edgeIdx++) {
          drawEdgeIcon(edgeIdx, 'entry', t('graveEntry'));
          drawEdgeIcon(edgeIdx, 'headstone', t('graveHeadstone'));

          const p1 = pts[edgeIdx];
          const p2 = pts[(edgeIdx + 1) % pts.length];
          if (!p1 || !p2) continue;
          const midpoint = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
          const centroid = {
            x: pts.reduce((sum, p) => sum + p.x, 0) / pts.length,
            y: pts.reduce((sum, p) => sum + p.y, 0) / pts.length,
          };
          const outwardX = midpoint.x - centroid.x;
          const outwardY = midpoint.y - centroid.y;
          const outwardLength = Math.hypot(outwardX, outwardY);
          const distance = 38 / z;
          const icon = document.createElementNS(NS, 'g');
          icon.setAttribute(
            'transform',
            `translate(${midpoint.x + (outwardLength ? (outwardX / outwardLength) * distance : 0)} ${midpoint.y + (outwardLength ? (outwardY / outwardLength) * distance : 0)})`,
          );
          icon.setAttribute('class', 'row-edge-icon grave-start');
          icon.setAttribute('title', 'Numeroi haudat alkaen t\u00e4lt\u00e4 sivulta');
          icon.setAttribute('data-owner', node.getAttribute('id') ?? '');
          icon.setAttribute('data-grave-start-side', String(edgeIdx));
          icon.style.cursor = 'pointer';
          const circle = document.createElementNS(NS, 'circle');
          circle.setAttribute('r', String(9 / z));
          circle.setAttribute('fill', '#2563eb');
          circle.setAttribute('stroke', '#fff');
          circle.setAttribute('stroke-width', String(1.5 / z));
          const text = document.createElementNS(NS, 'text');
          text.setAttribute('text-anchor', 'middle');
          text.setAttribute('dominant-baseline', 'central');
          text.setAttribute('fill', '#fff');
          // The row's first place, so a row numbered from 7 shows 7. Three or more digits get a smaller font.
          const firstPlace = String(placeFromOf(node));
          text.setAttribute('font-size', String((firstPlace.length >= 3 ? 7 : 10) / z));
          text.setAttribute('font-weight', '700');
          text.textContent = firstPlace;
          icon.append(circle, text);
          canvas.overlay.append(icon);
        }
      }
    }

    // Render graves for selected row
    if (state.selectedRow && state.graves && state.graves.length > 0) {
      state.graves.forEach((grave, idx) => {
        if (!grave.points || grave.points.length < 3) return;

        const poly = document.createElementNS(NS, 'polygon');
        poly.setAttribute('points', formatPoints(grave.points));
        poly.setAttribute('fill', 'none');
        poly.setAttribute('stroke', '#3b82f6');
        poly.setAttribute('stroke-width', String(1.5 / z));
        poly.setAttribute('class', 'grave-polygon');
        poly.setAttribute('data-grave-index', String(idx));
        poly.setAttribute('fill', 'rgba(59, 130, 246, 0.08)');
        canvas.overlay.append(poly);

        const centroid = {
          x: grave.points.reduce((sum, point) => sum + point.x, 0) / grave.points.length,
          y: grave.points.reduce((sum, point) => sum + point.y, 0) / grave.points.length,
        };
        const label = document.createElementNS(NS, 'text');
        label.setAttribute('x', String(centroid.x));
        label.setAttribute('y', String(centroid.y));
        label.setAttribute('text-anchor', 'middle');
        label.setAttribute('dominant-baseline', 'central');
        label.setAttribute('fill', '#1d4ed8');
        label.setAttribute('font-size', String(11 / z));
        label.setAttribute('font-weight', '700');
        label.setAttribute('pointer-events', 'none');
        label.setAttribute('class', 'grave-number');
        label.textContent = grave.place || String(idx + 1);
        canvas.overlay.append(label);
      });
      for (let index = 0; index < state.graves.length - 1; index++) {
        const shared = state.graves[index].points.filter((point) =>
          state.graves[index + 1].points.some(
            (candidate) => Math.hypot(point.x - candidate.x, point.y - candidate.y) < 0.0001,
          ),
        );
        if (shared.length < 2) continue;
        const [a, b] = shared;
        const handle = document.createElementNS(NS, 'circle');
        handle.setAttribute('cx', String((a.x + b.x) / 2));
        handle.setAttribute('cy', String((a.y + b.y) / 2));
        handle.setAttribute('r', String(5 / z));
        handle.setAttribute('class', 'handle grave-side-handle');
        handle.setAttribute('data-grave-side', String(index));
        handle.setAttribute('title', t('graveWidth'));
        canvas.overlay.append(handle);
      }
    }

    const selectedShape =
      sel?.nodeName === 'polygon'
        ? sel
        : isCurvedShape(sel)
          ? sel
          : sel?.nodeName === 'g'
            ? [...sel.children].find((child) => child.nodeName === 'polygon')
            : null;
    if (selectedShape) {
      const pts = isCurvedShape(selectedShape)
        ? getClosedShapePoints(selectedShape)
        : getPoints(selectedShape);
      const curves =
        state.drag?.kind === 'shape-curve' && state.drag.id === state.selection
          ? state.drag.curves
          : parseCurveEdges(selectedShape, pts.length);
      const canCurveShape = !['line', 'row'].includes(selectedShape.getAttribute('data-kind'));
      if (curves.some(Boolean) && selectedShape.nodeName === 'polygon') {
        const preview = document.createElementNS(NS, 'path');
        preview.setAttribute('d', formatClosedShapePath(pts, curves));
        preview.setAttribute('class', 'shape-curve-preview');
        canvas.overlay.append(preview);
      }
      if (selectedShape.getAttribute('data-kind') === 'line') {
        const storedEdge = (name) =>
          selectedShape.getAttribute(name) === null
            ? null
            : Number(selectedShape.getAttribute(name));
        // The arrow uses the same ends as the graves, so it always matches them.
        const ends =
          pts.length >= 3
            ? resolveRowEnds(pts, storedEdge('data-start'), storedEdge('data-end'))
            : { start: 0, end: 1 };
        const startIdx = ends.start;
        const endIdx = ends.end;
        const cl = centreLine(pts, startIdx, endIdx);
        if (cl) {
          const dirLine = document.createElementNS(NS, 'line');
          dirLine.setAttribute('x1', String(cl.a.x));
          dirLine.setAttribute('y1', String(cl.a.y));
          dirLine.setAttribute('x2', String(cl.b.x));
          dirLine.setAttribute('y2', String(cl.b.y));
          dirLine.setAttribute('class', 'draft');
          canvas.overlay.append(dirLine);
          const oneMark = document.createElementNS(NS, 'circle');
          oneMark.setAttribute('cx', String(cl.a.x));
          oneMark.setAttribute('cy', String(cl.a.y));
          oneMark.setAttribute('r', String(6 / z));
          oneMark.setAttribute('class', 'handle first');
          canvas.overlay.append(oneMark);
        }
      }
      pts.forEach((p, i) => {
        const c = document.createElementNS(NS, 'circle');
        c.setAttribute('cx', String(p.x));
        c.setAttribute('cy', String(p.y));
        c.setAttribute('r', String(5 / z));
        c.setAttribute('class', i === state.vertex ? 'handle active' : 'handle');
        c.setAttribute('data-owner', state.selection);
        c.setAttribute('data-index', String(i));
        canvas.overlay.append(c);
      });
      if (canWrite) {
        pts.forEach((p, i) => {
          const next = pts[(i + 1) % pts.length];
          const mx = (p.x + next.x) / 2;
          const my = (p.y + next.y) / 2;
          const c = document.createElementNS(NS, 'circle');
          c.setAttribute('cx', String(mx));
          c.setAttribute('cy', String(my));
          c.setAttribute('r', String(3 / z));
          c.setAttribute('class', 'handle edge-midpoint');
          c.setAttribute('data-owner', state.selection);
          c.setAttribute('data-edge', String(i));
          c.setAttribute('title', t('insertVertex'));
          canvas.overlay.append(c);
        });
      }
      if (canCurveShape) {
        pts.forEach((point, index) => {
          const next = pts[(index + 1) % pts.length];
          const curve = curves[index] ?? defaultShapeCurve(point, next);
          for (const [controlIndex, control] of [
            [0, curve.c1],
            [1, curve.c2],
          ]) {
            const handle = document.createElementNS(NS, 'circle');
            handle.setAttribute('cx', String(control.x));
            handle.setAttribute('cy', String(control.y));
            handle.setAttribute('r', String(3 / z));
            handle.setAttribute('class', 'handle shape-curve-handle');
            handle.setAttribute('data-owner', state.selection);
            handle.setAttribute('data-shape-curve-edge', String(index));
            handle.setAttribute('data-shape-curve-control', String(controlIndex));
            handle.setAttribute('title', t('curveHandle'));
            canvas.overlay.append(handle);
          }
          if (curves[index]) {
            for (const control of [curves[index].c1, curves[index].c2]) {
              const guide = document.createElementNS(NS, 'line');
              guide.setAttribute('x1', String(control === curves[index].c1 ? point.x : next.x));
              guide.setAttribute('y1', String(control === curves[index].c1 ? point.y : next.y));
              guide.setAttribute('x2', String(control.x));
              guide.setAttribute('y2', String(control.y));
              guide.setAttribute('class', 'curve-guide');
              guide.setAttribute('stroke-width', String(0.75 / z));
              guide.setAttribute('vector-effect', 'non-scaling-stroke');
              canvas.overlay.append(guide);
            }
          }
        });
      }
    }
  }

  /**
   * Check if an element is visible (not hidden by section focus).
   * @param {Element} el
   * @returns {boolean}
   */
  function isElementVisible(el) {
    if (!state.focusedSection) return true;

    // Check if element or any ancestor has sm-hidden class
    if (el.classList.contains('sm-hidden')) return false;
    if (el.closest('.sm-hidden')) return false;

    // For rows and graves, check if they belong to focused section
    const section = el.getAttribute('data-section');
    if (section && section !== state.focusedSection) return false;

    return true;
  }

  // Pointer handling.

  /** @param {PointerEvent} e @param {{x:number,y:number}} v @param {Element | null} target */
  /** Counts background drags, so each drag gets its own undo step. */
  let dragSeq = 0;

  /** The layer name of the element with this id, or null. */
  function layerOfId(id) {
    return resolve(doc, id)?.closest?.('g[data-layer]')?.getAttribute('data-layer') ?? null;
  }

  /**
   * Pointer events report detail 0, so count double clicks here: a second press
   * within 400 ms and 8 px of the first one.
   */
  let lastDownAt = 0;
  let lastDownScreen = null;
  function isDoublePress(e, v) {
    const now = e.timeStamp ?? performance.now();
    const at = toScreen(canvas.viewport, v.x, v.y);
    const prev = lastDownScreen;
    const double =
      prev !== null && now - lastDownAt < 400 && Math.hypot(at.x - prev.x, at.y - prev.y) < 8;
    lastDownAt = now;
    lastDownScreen = double ? null : at;
    return double || e.detail === 2;
  }

  function onDown(e, v, target) {
    if (!v) return;
    if (aiMapping.onPointerDown(e, v, target)) return;
    const doublePress = isDoublePress(e, v);
    const startIcon = target?.closest?.('[data-grave-start-side][data-owner]');
    if (startIcon && canWrite) {
      const id = startIcon.getAttribute('data-owner');
      const edgeIndex = Number(startIcon.getAttribute('data-grave-start-side'));
      commit(setGraveStartEdgeCommand(doc, id, edgeIndex));
      return;
    }
    const entryIcon = target?.closest?.('[data-entry-side][data-owner]');
    if (entryIcon && canWrite) {
      const id = entryIcon.getAttribute('data-owner');
      const edgeIndex = Number(entryIcon.getAttribute('data-entry-side'));
      commit(setEntryEdgeCommand(doc, id, edgeIndex));
      return;
    }
    const headstoneIcon = target?.closest?.('[data-headstone-side][data-owner]');
    if (headstoneIcon && canWrite) {
      const id = headstoneIcon.getAttribute('data-owner');
      const edgeIndex = Number(headstoneIcon.getAttribute('data-headstone-side'));
      commit(setHeadstoneEdgeCommand(doc, id, edgeIndex));
      return;
    }
    // Double-click to close any closed polygon/polyline drawing.
    if (
      doublePress &&
      (state.tool === 'road' ||
        state.tool === 'pathway' ||
        state.tool === 'section' ||
        state.tool === 'line' ||
        state.tool === 'pair' ||
        (state.tool === 'feature' && !isPointKind(state.featureKind)))
    ) {
      if (state.draft && state.draft.length >= minDraftPoints()) {
        closeDraft();
        return;
      }
    }
    const roadCenterHandle = target?.closest?.('[data-road-center-index][data-owner]');
    if (roadCenterHandle && canWrite) {
      const id = roadCenterHandle.getAttribute('data-owner');
      const index = Number(roadCenterHandle.getAttribute('data-road-center-index'));
      const element = resolve(doc, id);
      if (element) {
        if (!isRoadEditable(element.getAttribute('data-kind'))) return;
        state.selection = id;
        state.vertex = index;
        state.selectedHandle = null;
        state.drag = { kind: 'road-center', id, index, last: v };
        render();
        renderPanels();
        return;
      }
    }
    const roadEdgeHandle = target?.closest?.('[data-road-edge-index][data-owner]');
    if (roadEdgeHandle && canWrite) {
      const id = roadEdgeHandle.getAttribute('data-owner');
      const edgeIndex = Number(roadEdgeHandle.getAttribute('data-road-edge-index'));
      const element = resolve(doc, id);
      if (element) {
        if (!isRoadEditable(element.getAttribute('data-kind'))) return;
        const points = getPathPoints(element);
        const p1 = points[edgeIndex];
        const p2 = points[edgeIndex + 1];
        if (p1 && p2) {
          const midpoint = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
          const scene = snapScene(id);
          const snapped = snapWithInk(midpoint, scene);
          const nextPoints = points.slice();
          nextPoints.splice(edgeIndex + 1, 0, snapped);
          const profile = parseRoadProfile(element, points);
          const p1Profile = profile[edgeIndex] ?? profile[0];
          const p2Profile = profile[edgeIndex + 1] ?? profile[profile.length - 1];
          const midProfile = {
            x: snapped.x,
            y: snapped.y,
            left: p1Profile && p2Profile ? (p1Profile.left + p2Profile.left) / 2 : 4,
            right: p1Profile && p2Profile ? (p1Profile.right + p2Profile.right) / 2 : 4,
            confidence:
              p1Profile && p2Profile ? (p1Profile.confidence + p2Profile.confidence) / 2 : 1,
            locked: false,
          };
          const nextProfile = profile.slice();
          nextProfile.splice(edgeIndex + 1, 0, midProfile);
          const curves = parseRoadEdgeCurves(element, points.length - 1);
          curves.left.splice(edgeIndex, 1, null, null);
          curves.right.splice(edgeIndex, 1, null, null);
          commit(
            setRoadGeometryCommand(
              doc,
              id,
              { points: nextPoints, profile: nextProfile, curves },
              t('insertVertex'),
            ),
          );
          state.selection = id;
          state.vertex = edgeIndex + 1;
          render();
          renderPanels();
          return;
        }
      }
    }
    const roadSurface = target?.closest?.('[data-source-road][data-kind]');
    if (roadSurface && state.tool === 'select') {
      const id = roadSurface.getAttribute('data-source-road');
      const kind = roadSurface.getAttribute('data-kind');
      const layer = kind === 'pathway' ? 'pathways' : 'roads';
      if (id) {
        state.selection = id;
        state.vertex = null;
        state.selectedRow = null;
        state.graves = [];
        state.selectedHandle = null;
        if (canWrite && !state.moveLocked.has(layer)) {
          state.drag = { kind: 'move', id, last: v };
        }
        render();
        renderPanels();
        return;
      }
    }
    const roadWidthHandle = target?.closest?.('[data-road-width-side][data-owner]');
    if (roadWidthHandle && canWrite) {
      const id = roadWidthHandle.getAttribute('data-owner');
      const index = Number(roadWidthHandle.getAttribute('data-road-index'));
      const side = roadWidthHandle.getAttribute('data-road-width-side');
      const element = resolve(doc, id);
      if (!element || !isRoadEditable(element.getAttribute('data-kind'))) return;
      const matchesSelection =
        state.selectedHandle?.kind === 'road-width' &&
        state.selectedHandle.id === id &&
        state.selectedHandle.index === index &&
        state.selectedHandle.side === side;
      if (!matchesSelection) {
        state.selectedHandle = { kind: 'road-width', id, index, side };
        state.selection = id;
        state.drag = null;
        render();
        renderPanels();
        return;
      }
      const el = resolve(doc, id);
      if (el) {
        const points = getPathPoints(el);
        const profile = parseRoadProfile(el, points);
        const prevSide = el.getAttribute(`data-road-width-${side}`);
        const prevProfileRaw = el.getAttribute('data-road-profile');
        state.drag = {
          kind: 'road-width',
          id,
          index,
          side,
          last: v,
          prevProfile: serializeRoadProfile(profile),
          prevProfileRaw,
          prevSide,
          profile,
        };
      }
      return;
    }
    const draftHandle = target?.closest?.('[data-draft-index]');
    if (draftHandle && canWrite && state.draft) {
      const index = Number(draftHandle.getAttribute('data-draft-index'));
      if (Number.isInteger(index) && state.draft[index]) {
        // The first point's handle sits exactly where a click closes the draft.
        // A plain click (no movement) on it closes the draft on release; a drag
        // still moves the vertex.
        const closesOnFirst =
          index === 0 &&
          !state.draftClosed &&
          state.draft.length >= minDraftPoints() &&
          drawsClosedShapeOnClick();
        state.drag = {
          kind: 'draft-vertex',
          index,
          last: v,
          original: { ...state.draft[index] },
          closeOnClick: closesOnFirst,
        };
        return;
      }
    }
    const roadCurveHandle = target?.closest?.('[data-road-curve-side][data-owner]');
    if (roadCurveHandle && canWrite) {
      const id = roadCurveHandle.getAttribute('data-owner');
      const element = resolve(doc, id);
      if (element) {
        if (!isRoadEditable(element.getAttribute('data-kind'))) return;
        const side = roadCurveHandle.getAttribute('data-road-curve-side');
        const segment = Number(roadCurveHandle.getAttribute('data-road-curve-segment'));
        const control = Number(roadCurveHandle.getAttribute('data-road-curve-control'));
        const matchesSelection =
          state.selectedHandle?.kind === 'road-curve' &&
          state.selectedHandle.id === id &&
          state.selectedHandle.segment === segment &&
          state.selectedHandle.control === control &&
          state.selectedHandle.side === side;
        if (!matchesSelection) {
          state.selectedHandle = { kind: 'road-curve', id, side, segment, control };
          state.selection = id;
          state.drag = null;
          render();
          renderPanels();
          return;
        }
        const points = getPathPoints(element);
        const boundaries = roadBoundaryPoints(points, parseRoadProfile(element, points));
        const curves = parseRoadEdgeCurves(element, points.length - 1);
        if (!curves[side][segment])
          curves[side][segment] = defaultCurve(
            boundaries[side][segment],
            boundaries[side][segment + 1],
          );
        state.drag = {
          kind: 'road-curve',
          id,
          side,
          segment,
          control,
          curves,
          previous: element.getAttribute('data-road-edge-curves'),
          last: v,
        };
      }
      return;
    }
    const shapeCurveHandle = target?.closest?.('[data-shape-curve-edge][data-owner]');
    if (shapeCurveHandle && canWrite) {
      const id = shapeCurveHandle.getAttribute('data-owner');
      const element = resolve(doc, id);
      if (element) {
        const points = getClosedShapePoints(element);
        const edge = Number(shapeCurveHandle.getAttribute('data-shape-curve-edge'));
        const curves = parseCurveEdges(element, points.length);
        if (!curves[edge])
          curves[edge] = defaultShapeCurve(points[edge], points[(edge + 1) % points.length]);
        state.drag = {
          kind: 'shape-curve',
          id,
          edge,
          control: Number(shapeCurveHandle.getAttribute('data-shape-curve-control')),
          curves,
          points,
        };
      }
      return;
    }
    // Handle legacy draft curve handle dragging.
    const graveSideHandle = target?.closest?.('[data-grave-side].grave-side-handle');
    if (graveSideHandle && canWrite && state.selectedRow) {
      const graveIndex = Number(graveSideHandle.getAttribute('data-grave-side'));
      const row = resolve(doc, state.selectedRow);
      const graveCount = Number(row?.getAttribute('data-grave-count') || 0);
      const widths = loadGraveWidthsFromRow(row, graveCount);
      const layout = getGraveLayout(row, graveCount, widths);
      state.drag = {
        kind: 'grave-side',
        graveIndex,
        rowId: state.selectedRow,
        last: v,
        widths,
        axis: layout.axis,
        min: layout.min,
        max: layout.max,
      };
      return;
    }

    const edgeHandle = target?.closest?.('[data-edge][data-owner]');
    if (edgeHandle && canWrite) {
      const id = edgeHandle.getAttribute('data-owner');
      const edgeIndex = Number(edgeHandle.getAttribute('data-edge'));
      const scene = snapScene(id);
      const p = snapWithInk(v, scene);
      commit(insertVertexCommand(doc, id, edgeIndex, p));
      state.selection = id;
      state.vertex = edgeIndex + 1;
      render();
      renderPanels();
      return;
    }
    const handle = target?.closest?.('[data-index][data-owner]');
    if (handle) {
      state.selection = handle.getAttribute('data-owner');
      state.vertex = Number(handle.getAttribute('data-index'));
      // Handles drag straight away on press. The move lock covers whole
      // features only; the edit lock also stops handle edits.
      const handleLayer = layerOfId(state.selection);
      if (!handleLayer || !state.locked.has(handleLayer)) {
        state.drag = { kind: 'vertex', id: state.selection, index: state.vertex };
      }
      renderPanels();
      return;
    }
    // Drawing tools must receive clicks on top of the background image.
    // Background manipulation is reserved for Select mode so the image can
    // remain a tracing reference while sections and other geometry are drawn.
    if (state.tool === 'section') {
      addDraftPoint(v);
      return;
    }
    if (state.tool === 'scale') {
      addDraftPoint(v);
      return;
    }
    if (state.tool === 'north') {
      addDraftPoint(v);
      return;
    }
    if (state.tool === 'gps') {
      // GPS tool: single click to set reference point
      state.gpsRefPoint = v;
      state.tool = 'select';
      void finishGpsCalibration();
      return;
    }
    if (state.tool === 'line' || state.tool === 'pair') {
      if (canWrite) addDraftPoint(v);
      return;
    }
    if (state.tool === 'wand') {
      // A click runs the wand on release; a drag draws the rectangle for the corner finder.
      if (canWrite) {
        state.wandGesture = {
          start: v,
          sx: e.clientX,
          sy: e.clientY,
          pointerType: e.pointerType,
          drag: false,
        };
      }
      return;
    }
    if (state.tool === 'roadwand') {
      if (canWrite) void runRoadMagicWand(v);
      return;
    }
    if (state.tool === 'road' || state.tool === 'pathway') {
      if (canWrite) addDraftPoint(v);
      return;
    }
    if (state.tool === 'feature' && !isPointKind(state.featureKind)) {
      if (canWrite) addDraftPoint(v);
      return;
    }
    if (
      target?.getAttribute?.('data-role') === 'bg-scale' &&
      state.tool === 'select' &&
      !state.locked.has('background')
    ) {
      const bgId = target.getAttribute('data-bg-id') || null;
      state.activeBg = bgId;
      state.drag = canMoveBackground()
        ? { kind: 'bg-scale', bgId, start: v, mergeKey: `bg-scale:${bgId}:${++dragSeq}` }
        : null;
      if (!state.drag) showBanner(t('layerMoveLock'));
      render();
      renderPanels();
      return;
    }
    const bgTarget = target?.closest?.('[data-role="bg"]');
    if (bgTarget && state.tool === 'select' && !state.locked.has('background')) {
      const bgId = bgTarget.getAttribute('data-bg-id') || null;
      state.activeBg = bgId;
      state.drag = canMoveBackground()
        ? { kind: 'bg-move', bgId, last: v, mergeKey: `bg-move:${bgId}:${++dragSeq}` }
        : null;
      if (!state.drag) showBanner(t('layerMoveLock'));
      render();
      renderPanels();
      return;
    }
    if (state.tool === 'feature' || state.tool === 'grave') {
      if (canWrite) {
        const p = snapWithInk(v, snapScene(null));
        state.draft = null;
        if (state.tool === 'feature') {
          state.pendingPoint = { x: p.x, y: p.y };
          state.pendingGrave = null;
        } else {
          state.pendingGrave = { x: p.x, y: p.y };
          state.pendingPoint = null;
        }
        renderOverlay();
        renderPanels();
      }
      return;
    }
    const hit = target?.closest?.('[id]');
    const layer = hit?.closest?.('g[data-layer]')?.getAttribute('data-layer');
    if (
      hit &&
      layer &&
      GEOMETRY_TAGS.has(hit.nodeName) &&
      !state.locked.has(layer) &&
      isElementVisible(hit)
    ) {
      state.selection = hit.getAttribute('id');
      state.selectedHandle = null;
      state.vertex = null;

      if (['line', 'row'].includes(hit.getAttribute('data-kind'))) {
        state.selectedRow = state.selection;
        renderGraves();
      } else {
        state.selectedRow = null;
        state.graves = [];
      }

      if (state.moveLocked.has(layer)) {
        state.drag = null;
      } else if (layer === 'sections' && (state.groupMoveSections || e.shiftKey)) {
        state.drag = { kind: 'move-sections', last: v };
      } else {
        state.drag = { kind: 'move', id: state.selection, last: v };
      }
    } else {
      state.selection = null;
      state.selectedHandle = null;
      state.vertex = null;
      state.selectedRow = null;
      state.graves = [];
    }
    render();
    renderPanels();
  }

  /** @param {PointerEvent} e @param {{x:number,y:number}} v */
  function onMove(e, v) {
    if (!v) return;
    if (aiMapping.onPointerMove(e, v)) return;
    if (state.wandGesture) {
      updateWandGesture(e, v);
      return;
    }
    state.pointer = v;
    updateStatus();
    const d = state.drag;
    if (state.draft) scheduleOverlayRender();
    if (!d) return;
    if (d.kind === 'road-center' && canWrite) {
      const element = resolve(doc, d.id);
      if (!element) return;
      if (!isRoadEditable(element.getAttribute('data-kind'))) return;
      const points = getPathPoints(element);
      if (!points[d.index]) return;
      const scene = snapScene(d.id);
      // Magnet onto other roads' center points so two roads can join.
      const point =
        nearestPointWithin(v, roadCenterCandidates(d.id), {
          zoom: canvas.viewport.zoom,
          radiusPx: state.snapThreshold,
        }) ?? snapWithInk(v, scene);
      const profile = parseRoadProfile(element, points);
      points[d.index] = point;
      profile[d.index] = {
        ...(profile[d.index] ?? { left: 4, right: 4, confidence: 1, locked: false }),
        x: point.x,
        y: point.y,
      };
      const curves = parseRoadEdgeCurves(element, points.length - 1);
      commitWithCascade(
        setRoadGeometryCommand(
          doc,
          d.id,
          { points, profile, curves },
          'Siirrä tien keskipistettä',
          `road-center:${d.id}:${d.index}`,
        ),
        d.id,
        { mergeSync: d.id, skipPanels: true },
      );
      d.last = v;
      scheduleOverlayRender();
    } else if (d.kind === 'draft-vertex' && canWrite) {
      const scene = snapScene(null);
      const point = snapWithInk(v, scene);
      state.draft[d.index] = { x: point.x, y: point.y };
      d.last = v;
      scheduleOverlayRender();
    } else if (d.kind === 'road-curve' && canWrite) {
      const element = resolve(doc, d.id);
      if (!element || !isRoadEditable(element.getAttribute('data-kind'))) return;
      const curve = d.curves[d.side][d.segment];
      const control = d.control === 0 ? 'c1' : 'c2';
      curve[control] = { x: v.x, y: v.y };
      element?.setAttribute('data-road-edge-curves', serializeRoadEdgeCurves(d.curves));
      d.last = v;
      scheduleOverlayRender();
    } else if (d.kind === 'shape-curve' && canWrite) {
      const curve = d.curves[d.edge];
      const control = d.control === 0 ? 'c1' : 'c2';
      curve[control] = { x: v.x, y: v.y };
      d.last = v;
      scheduleOverlayRender();
    } else if (d.kind === 'road-width' && canWrite) {
      const el = resolve(doc, d.id);
      if (!el) return;
      if (!isRoadEditable(el.getAttribute('data-kind'))) return;
      const points = getPathPoints(el);
      const p = d.profile[d.index];
      if (!p) return;
      const prev = points[Math.max(0, d.index - 1)];
      const next = points[Math.min(points.length - 1, d.index + 1)];
      const dx = next.x - prev.x;
      const dy = next.y - prev.y;
      const length = Math.hypot(dx, dy);
      if (!length) return;
      const nx = -dy / length;
      const ny = dx / length;
      const deltaX = v.x - p.x;
      const deltaY = v.y - p.y;
      const projected = (deltaX * nx + deltaY * ny) * (d.side === 'left' ? 1 : -1);
      p[d.side] = Math.max(0, projected);
      p.locked = true;
      el.setAttribute('data-road-profile', serializeRoadProfile(d.profile));
      el.setAttribute(`data-road-width-${d.side}`, String(Math.max(0, projected)));
      d.last = v;
      scheduleOverlayRender();
    } else if (d.kind === 'grave-side' && canWrite) {
      const row = resolve(doc, d.rowId);
      if (!row || d.max <= d.min) return;
      const projection = v.x * d.axis.x + v.y * d.axis.y;
      const total = d.widths.reduce((sum, width) => sum + width, 0);
      const target = ((projection - d.min) / (d.max - d.min)) * total;
      d.widths.splice(0, d.widths.length, ...moveGraveDivider(d.widths, d.graveIndex, target));
      state.graves = getGraveLayout(row, d.widths.length, d.widths).graves;
      d.last = v;
      scheduleOverlayRender();
    } else if (d.kind === 'vertex' && canWrite) {
      const scene = snapScene(d.id);
      const p = snapWithInk(v, scene);
      commitWithCascade(moveVertexCommand(doc, d.id, d.index, p, `vtx:${d.id}:${d.index}`), d.id, {
        mergeSync: d.id,
        skipPanels: true,
      });
    } else if (d.kind === 'move' && canWrite) {
      const dx = v.x - d.last.x;
      const dy = v.y - d.last.y;
      if (dx === 0 && dy === 0) return;
      d.last = v;
      commitWithCascade(moveElementCommand(doc, d.id, dx, dy, `mv:${d.id}`), d.id, {
        mergeSync: d.id,
        skipPanels: true,
      });
    } else if (d.kind === 'move-sections' && canWrite) {
      if (state.locked.has('sections')) return;
      const dx = v.x - d.last.x;
      const dy = v.y - d.last.y;
      if (dx === 0 && dy === 0) return;
      d.last = v;
      const refs = [];
      for (const node of walkElements(doc.documentElement)) {
        if (nearestLayer(node) === 'sections' && GEOMETRY_TAGS.has(node.nodeName)) {
          const id = node.getAttribute('id');
          if (id) refs.push(id);
        }
      }
      if (refs.length > 0) {
        commit(moveElementsCommand(doc, refs, dx, dy, 'mv:sections-group'), {
          mergeSync: refs,
          skipPanels: true,
        });
      }
    } else if (d.kind === 'bg-move' && canMoveBackground()) {
      const dx = v.x - d.last.x;
      const dy = v.y - d.last.y;
      d.last = v;
      const item = listBackgroundItems(doc).find((b) => b.id === d.bgId);
      if (!item) return;
      commit(
        bgPlacementCommand(
          doc,
          d.bgId,
          {
            'data-dx': String(item.dx + dx),
            'data-dy': String(item.dy + dy),
          },
          d.mergeKey,
        ),
        { mergeSyncBg: d.bgId, skipPanels: true },
      );
    } else if (d.kind === 'bg-scale' && canMoveBackground()) {
      const item = listBackgroundItems(doc).find((b) => b.id === d.bgId);
      const dims = item ? bgDimensions(item) : null;
      if (!item || !dims) return;
      const scale = Math.max(0.01, (v.x - item.dx) / dims.w);
      commit(
        bgPlacementCommand(
          doc,
          d.bgId,
          {
            'data-scale': scale.toFixed(4).replace(/0+$/, '').replace(/\.$/, ''),
          },
          d.mergeKey,
        ),
        { mergeSyncBg: d.bgId, skipPanels: true },
      );
    }
  }

  function onCancel() {
    aiMapping.onPointerCancel();
    if (state.wandGesture) {
      const gesture = state.wandGesture;
      state.wandGesture = null;
      if (gesture.drag) state.draft = null;
      renderOverlay();
    }
    const drag = state.drag;
    if (!drag) return;
    if (drag.kind === 'road-curve') {
      const element = resolve(doc, drag.id);
      if (element) {
        if (drag.previous === null) element.removeAttribute('data-road-edge-curves');
        else element.setAttribute('data-road-edge-curves', drag.previous);
      }
    } else if (drag.kind === 'road-width') {
      const element = resolve(doc, drag.id);
      if (element) {
        if (drag.prevProfileRaw === null) element.removeAttribute('data-road-profile');
        else element.setAttribute('data-road-profile', drag.prevProfileRaw);
        if (drag.prevSide === null) element.removeAttribute(`data-road-width-${drag.side}`);
        else element.setAttribute(`data-road-width-${drag.side}`, drag.prevSide);
      }
    } else if (drag.kind === 'draft-vertex' && state.draft?.[drag.index]) {
      state.draft[drag.index] = { ...drag.original };
    }
    state.drag = null;
    scheduleOverlayRender();
    render();
  }

  function onUp(e, v) {
    if (aiMapping.onPointerUp(e, v)) return;
    if (state.wandGesture) {
      const gesture = state.wandGesture;
      state.wandGesture = null;
      void finishWandGesture(gesture, v);
      return;
    }
    if (state.drag) {
      if (state.drag.kind === 'draft-vertex' && state.drag.closeOnClick) {
        const d = state.drag;
        state.drag = null;
        const cur = state.draft?.[d.index];
        const unmoved = cur && cur.x === d.original.x && cur.y === d.original.y;
        if (unmoved) {
          closeDraft();
          return;
        }
        scheduleOverlayRender();
        render();
        return;
      }
      if (state.drag.kind === 'road-curve' && canWrite) {
        const d = state.drag;
        const next = serializeRoadEdgeCurves(d.curves);
        commit(
          {
            label: t('roadCurve'),
            do(target) {
              resolve(target, d.id)?.setAttribute('data-road-edge-curves', next);
            },
            undo(target) {
              const element = resolve(target, d.id);
              if (!element) return;
              if (d.previous === null) element.removeAttribute('data-road-edge-curves');
              else element.setAttribute('data-road-edge-curves', d.previous);
            },
          },
          { skipPanels: false },
        );
      } else if (state.drag.kind === 'shape-curve' && canWrite) {
        const d = state.drag;
        commit(setCurveEdgeCommand(doc, d.id, d.edge, d.curves[d.edge], t('curveEdge')), {
          skipPanels: false,
        });
      } else if (state.drag.kind === 'road-width' && canWrite) {
        const d = state.drag;
        const nextProfile = serializeRoadProfile(d.profile);
        commit(
          {
            label: t('roadWidthLeft'),
            do(target) {
              const el = resolve(target, d.id);
              if (el) {
                el.setAttribute('data-road-profile', nextProfile);
                el.setAttribute(`data-road-width-${d.side}`, String(d.profile[d.index][d.side]));
              }
            },
            undo(target) {
              const el = resolve(target, d.id);
              if (el) {
                if (d.prevProfileRaw === null) el.removeAttribute('data-road-profile');
                else el.setAttribute('data-road-profile', d.prevProfileRaw);
                if (d.prevSide === null) el.removeAttribute(`data-road-width-${d.side}`);
                else el.setAttribute(`data-road-width-${d.side}`, d.prevSide);
              }
            },
          },
          { skipPanels: false },
        );
      } else if (state.drag.kind === 'grave-side' && canWrite && state.selectedRow) {
        const rowEl = resolve(doc, state.selectedRow);
        if (rowEl) {
          history.execute(
            setAttributesCommand(doc, state.selectedRow, {
              'data-grave-widths': state.drag.widths.map((width) => width.toFixed(4)).join(','),
            }),
            doc,
          );
          docRevision++;
          autosave.markDirty();
        }
      }
      state.drag = null;
      render();
      renderPanels();
    }
  }

  /** A statue or tree is one point; every other feature kind takes a shape. */
  function isPointKind(kind) {
    return FEATURE_TOOL_KINDS.find((k) => k.kind === kind)?.shape === 'point';
  }

  /** Fewest points a draft needs before it can close (a path is a polyline). */
  function minDraftPoints() {
    if (state.tool === 'scale' || state.tool === 'north') return 2;
    if (state.tool === 'road' || state.tool === 'pathway' || state.tool === 'roadwand') return 2;
    return state.tool === 'feature' && state.featureKind === 'path' ? 2 : 3;
  }

  function addDraftPoint(v) {
    if ((state.tool === 'road' || state.tool === 'roadwand') && !isRoadEditable('road')) {
      showBanner(t('layerLocked'));
      return;
    }
    if (state.tool === 'pathway' && !isRoadEditable('pathway')) {
      showBanner(t('layerLocked'));
      return;
    }
    if (state.draftClosed) return;
    const scene = snapScene(null);
    const p = snapWithInk(v, scene);
    if (!state.draft) {
      state.draft = [];
      state.draftClosed = false;
    }
    const isPoly = !(state.tool === 'feature' && state.featureKind === 'path');
    if (isPoly && state.draft.length >= 3) {
      const first = state.draft[0];
      const screenDist = Math.hypot(
        toScreen(canvas.viewport, first.x, first.y).x - toScreen(canvas.viewport, p.x, p.y).x,
        toScreen(canvas.viewport, first.x, first.y).y - toScreen(canvas.viewport, p.x, p.y).y,
      );
      if (screenDist <= CLOSE_RADIUS_PX) {
        closeDraft();
        return;
      }
    }
    state.draft.push({ x: p.x, y: p.y });
    syncStoredDraft();
    renderOverlay();
    renderPanels();
  }

  /** Tools whose draft closes when the first point is clicked again. */
  function drawsClosedShapeOnClick() {
    if (['section', 'line', 'pair', 'road', 'pathway'].includes(state.tool)) return true;
    return (
      state.tool === 'feature' && !isPointKind(state.featureKind) && state.featureKind !== 'path'
    );
  }

  function closeDraft() {
    if (!state.draft || state.draft.length < minDraftPoints()) return;
    state.draftClosed = true;
    syncStoredDraft();
    // Handle scale calibration tool completion
    if (state.tool === 'scale' && state.draft.length >= 2) {
      void finishScaleCalibration();
      return;
    }
    // Handle north calibration tool completion
    if (state.tool === 'north' && state.draft.length >= 2) {
      void finishNorthCalibration();
      return;
    }
    renderOverlay();
    renderPanels(); // shows the label form
  }

  /**
   * Calculate distance between two points.
   * @param {{x: number, y: number}} p1
   * @param {{x: number, y: number}} p2
   * @returns {number}
   */
  function distance(p1, p2) {
    return Math.hypot(p2.x - p1.x, p2.y - p1.y);
  }

  /**
   * Finish scale calibration: show dialog to enter real-world length.
   */
  async function finishScaleCalibration() {
    if (!state.draft || state.draft.length < 2) {
      state.draft = null;
      state.draftClosed = false;
      state.tool = 'select';
      render();
      return;
    }

    const p1 = state.draft[0];
    const p2 = state.draft[1];
    const vectorLength = distance(p1, p2);

    const dialog = document.createElement('dialog');
    dialog.className = 'scale-calibration-dialog';
    dialog.innerHTML = `
      <div class="scale-dialog-content">
        <h3>${t('scaleTitle')}</h3>
        <p>${t('scaleReferenceLine')}: ${vectorLength.toFixed(2)} ${t('units')}</p>
        <div class="form-group">
          <label for="scale-input">${t('scaleRealWorldLength')}</label>
          <input
            id="scale-input"
            type="number"
            name="scale"
            placeholder="62.7"
            step="0.1"
            min="0.01"
            required
          />
        </div>
        <div class="dialog-buttons">
          <button class="scale-cancel-btn">${t('scaleCancel')}</button>
          <button class="scale-submit-btn" disabled>${t('scaleSet')}</button>
        </div>
      </div>
    `;

    const input = dialog.querySelector('#scale-input');
    const submitBtn = dialog.querySelector('.scale-submit-btn');
    const cancelBtn = dialog.querySelector('.scale-cancel-btn');

    // Enable submit button when input is valid
    input.addEventListener('input', () => {
      const value = parseFloat(input.value);
      submitBtn.disabled = !Number.isFinite(value) || value <= 0;
    });

    // Handle submit
    submitBtn.addEventListener('click', () => {
      const realWorldLength = parseFloat(input.value);
      if (!Number.isFinite(realWorldLength) || realWorldLength <= 0) return;

      try {
        const metersPerUnit = calculateScale(vectorLength, realWorldLength);
        setMetersPerUnit(root, metersPerUnit);
        state.message = t('scaleSetSuccess', { metersPerUnit: metersPerUnit.toFixed(4) });
        history.addCommand({
          undo: () => resetScale(root),
          redo: () => setMetersPerUnit(root, metersPerUnit),
        });
        dialog.close();
      } catch (err) {
        state.message = `Error: ${err.message}`;
      }

      state.draft = null;
      state.draftClosed = false;
      state.tool = 'select';
      render();
      renderPanels();
    });

    // Handle cancel
    cancelBtn.addEventListener('click', () => {
      dialog.close();
      state.draft = null;
      state.draftClosed = false;
      state.tool = 'select';
      render();
      renderPanels();
    });

    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  }

  /**
   * Finish north calibration: show interactive dialog with rotating arrow.
   */
  async function finishNorthCalibration() {
    if (!state.draft || state.draft.length < 2) {
      state.draft = null;
      state.draftClosed = false;
      state.tool = 'select';
      render();
      return;
    }

    const dialog = document.createElement('dialog');
    dialog.className = 'north-calibration-dialog';

    // Current bearing (default to 0 = North)
    let currentBearing = 0;

    dialog.innerHTML = `
      <div class="north-dialog-content">
        <h3>${t('northTitle')}</h3>
        <p>${t('northHint')}</p>
        
        <div class="compass-container">
          <svg class="compass-rose" width="240" height="240" viewBox="0 0 240 240">
            <!-- Background circle -->
            <circle cx="120" cy="120" r="110" fill="none" stroke="var(--line)" stroke-width="2"/>
            
            <!-- Cardinal directions -->
            <text x="120" y="30" text-anchor="middle" class="cardinal cardinal-n">N</text>
            <text x="210" y="125" text-anchor="middle" class="cardinal cardinal-e">E</text>
            <text x="120" y="215" text-anchor="middle" class="cardinal cardinal-s">S</text>
            <text x="30" y="125" text-anchor="middle" class="cardinal cardinal-w">W</text>
            
            <!-- Degree marks -->
            <g class="degree-marks" stroke="var(--line)" stroke-width="1" opacity="0.5">
              <line x1="120" y1="15" x2="120" y2="25"/>
              <line x1="171" y1="21" x2="166" y2="31"/>
              <line x1="210" y1="60" x2="203" y2="67"/>
              <line x1="225" y1="120" x2="215" y2="120"/>
              <line x1="210" y1="180" x2="203" y2="173"/>
              <line x1="171" y1="219" x2="166" y2="209"/>
              <line x1="120" y1="225" x2="120" y2="215"/>
              <line x1="69" y1="219" x2="74" y2="209"/>
              <line x1="30" y1="180" x2="37" y2="173"/>
              <line x1="15" y1="120" x2="25" y2="120"/>
              <line x1="30" y1="60" x2="37" y2="67"/>
              <line x1="69" y1="21" x2="74" y2="31"/>
            </g>
            
            <!-- Rotating arrow (north indicator) -->
            <g class="arrow-group" id="arrow-group">
              <polygon points="120,40 115,70 120,65 125,70" fill="#f97316" stroke="#000" stroke-width="1"/>
              <line x1="120" y1="65" x2="120" y2="120" stroke="#f97316" stroke-width="2"/>
            </g>
          </svg>
        </div>

        <div class="bearing-display">
          <div class="bearing-value">${currentBearing}°</div>
          <div class="bearing-cardinal">${getCardinal(currentBearing)}</div>
        </div>

        <div class="form-group">
          <label for="north-input">${t('northBearing')}</label>
          <input
            id="north-input"
            type="number"
            value="0"
            min="0"
            max="360"
            step="1"
          />
          <small>${t('northBearingHint')}</small>
        </div>

        <div class="dialog-buttons">
          <button class="north-cancel-btn">${t('scaleCancel')}</button>
          <button class="north-submit-btn">${t('scaleSet')}</button>
        </div>
      </div>
    `;

    const arrowGroup = dialog.querySelector('#arrow-group');
    const input = dialog.querySelector('#north-input');
    const submitBtn = dialog.querySelector('.north-submit-btn');
    const cancelBtn = dialog.querySelector('.north-cancel-btn');
    const bearingValue = dialog.querySelector('.bearing-value');
    const bearingCardinal = dialog.querySelector('.bearing-cardinal');

    // Update display
    function updateDisplay(bearing) {
      currentBearing = ((bearing % 360) + 360) % 360;
      input.value = Math.round(currentBearing);
      bearingValue.textContent = Math.round(currentBearing) + '°';
      bearingCardinal.textContent = getCardinal(currentBearing);

      // Rotate arrow
      const rotation = -currentBearing;
      arrowGroup.setAttribute('transform', `rotate(${rotation} 120 120)`);
    }

    // Mouse drag on compass
    let isDragging = false;
    dialog.querySelector('.compass-rose').addEventListener('mousedown', (e) => {
      isDragging = true;
      updateBearingFromMouse(e);
    });

    document.addEventListener('mousemove', (e) => {
      if (!isDragging || !dialog.open) return;
      updateBearingFromMouse(e);
    });

    document.addEventListener('mouseup', () => {
      isDragging = false;
    });

    function updateBearingFromMouse(e) {
      const svg = dialog.querySelector('.compass-rose');
      const rect = svg.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const angle = Math.atan2(e.clientY - cy, e.clientX - cx);
      const bearing = (angle * 180) / Math.PI + 90;
      updateDisplay(bearing);
    }

    // Input field changes
    input.addEventListener('input', () => {
      const bearing = parseFloat(input.value) || 0;
      if (Number.isFinite(bearing)) {
        updateDisplay(bearing);
      }
    });

    // Keyboard control: Arrow keys ±1°, Shift+Arrow ±5°
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const delta = e.shiftKey ? -5 : -1;
        updateDisplay(currentBearing + delta);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        const delta = e.shiftKey ? 5 : 1;
        updateDisplay(currentBearing + delta);
      } else if (e.key === 'Enter') {
        submitBtn.click();
      }
    });

    // Submit
    submitBtn.addEventListener('click', () => {
      const bearing = parseFloat(input.value) || 0;
      if (!Number.isFinite(bearing)) return;

      setNorthBearing(root, bearing);
      state.message = t('northSetSuccess', {
        bearing: Math.round(bearing),
        cardinal: getCardinal(bearing),
      });
      history.addCommand({
        undo: () => resetNorth(root),
        redo: () => setNorthBearing(root, bearing),
      });
      dialog.close();

      state.draft = null;
      state.draftClosed = false;
      state.tool = 'select';
      render();
      renderPanels();
    });

    // Cancel
    cancelBtn.addEventListener('click', () => {
      dialog.close();
      state.draft = null;
      state.draftClosed = false;
      state.tool = 'select';
      render();
      renderPanels();
    });

    document.body.append(dialog);
    dialog.showModal();
  }

  /**
   * Finish GPS calibration: set reference point with GPS coordinates.
   */
  async function finishGpsCalibration() {
    if (!state.gpsRefPoint) {
      state.gpsRefPoint = null;
      render();
      return;
    }

    const dialog = document.createElement('dialog');
    dialog.className = 'gps-calibration-dialog';

    const origin = getGpsOrigin(root);
    let isDeviceGPS = false;

    dialog.innerHTML = `
      <div class="gps-dialog-content">
        <h3>${t('gpsTitle')}</h3>
        <p>${t('gpsHint')}</p>

        <div class="gps-reference-point">
          <strong>${t('gpsRefPoint')}:</strong>
          <span class="gps-point-coords">x: ${state.gpsRefPoint.x.toFixed(1)}, y: ${state.gpsRefPoint.y.toFixed(1)}</span>
        </div>

        <div class="form-group">
          <label for="gps-lat">${t('gpsLatitude')}</label>
          <input
            id="gps-lat"
            type="text"
            name="latitude"
            value="${origin ? origin.lat.toFixed(6) : ''}"
            placeholder="e.g. 60.1234 or 60° 7' 24.24" N"
          />
          <small>${t('gpsLatitudeHint')}</small>
        </div>

        <div class="form-group">
          <label for="gps-lon">${t('gpsLongitude')}</label>
          <input
            id="gps-lon"
            type="text"
            name="longitude"
            value="${origin ? origin.lon.toFixed(6) : ''}"
            placeholder="e.g. 24.9876 or 24° 59' 15.36" E"
          />
          <small>${t('gpsLongitudeHint')}</small>
        </div>

        <div class="form-group">
          <button class="gps-device-btn" type="button">📍 ${t('gpsUseDevice')}</button>
        </div>

        <div class="gps-preview">
          <small>${t('gpsConverted')}:</small>
          <div class="gps-preview-text">—</div>
        </div>

        <div class="dialog-buttons">
          <button class="gps-cancel-btn">${t('scaleCancel')}</button>
          <button class="gps-submit-btn">${t('scaleSet')}</button>
        </div>
      </div>
    `;

    const latInput = dialog.querySelector('#gps-lat');
    const lonInput = dialog.querySelector('#gps-lon');
    const deviceBtn = dialog.querySelector('.gps-device-btn');
    const submitBtn = dialog.querySelector('.gps-submit-btn');
    const cancelBtn = dialog.querySelector('.gps-cancel-btn');
    const previewText = dialog.querySelector('.gps-preview-text');

    // Update preview
    function updatePreview() {
      try {
        const { lat, lon } = parseGPS(latInput.value, lonInput.value);
        previewText.textContent = formatGPS(lat, lon, 'decimal');
        previewText.className = 'gps-preview-text valid';
      } catch (err) {
        previewText.textContent = `Error: ${err.message}`;
        previewText.className = 'gps-preview-text error';
      }
    }

    latInput.addEventListener('input', updatePreview);
    lonInput.addEventListener('input', updatePreview);
    latInput.addEventListener('keydown', (e) => e.key === 'Enter' && submitBtn.click());
    lonInput.addEventListener('keydown', (e) => e.key === 'Enter' && submitBtn.click());

    // Device GPS button
    deviceBtn.addEventListener('click', async () => {
      deviceBtn.disabled = true;
      deviceBtn.textContent = '📍 ' + t('gpsRequesting');
      try {
        const { lat, lon } = await requestDeviceGPS();
        latInput.value = lat.toFixed(6);
        lonInput.value = lon.toFixed(6);
        isDeviceGPS = true;
        updatePreview();
        deviceBtn.textContent = '✓ ' + t('gpsReceived');
      } catch (err) {
        state.message = `GPS Error: ${err.message}`;
        deviceBtn.disabled = false;
        deviceBtn.textContent = '📍 ' + t('gpsUseDevice');
        render();
      }
    });

    // Submit
    submitBtn.addEventListener('click', () => {
      try {
        const { lat, lon } = parseGPS(latInput.value, lonInput.value);
        setGpsOrigin(root, state.gpsRefPoint.x, state.gpsRefPoint.y, lat, lon);

        const message = isDeviceGPS
          ? t('gpsSetSuccessDevice', { lat: lat.toFixed(6), lon: lon.toFixed(6) })
          : t('gpsSetSuccess', { lat: lat.toFixed(6), lon: lon.toFixed(6) });
        state.message = message;

        history.addCommand({
          undo: () => resetGpsOrigin(root),
          redo: () => setGpsOrigin(root, state.gpsRefPoint.x, state.gpsRefPoint.y, lat, lon),
        });

        dialog.close();
        state.gpsRefPoint = null;
        state.tool = 'select';
        render();
        renderPanels();
      } catch (err) {
        state.message = `Error: ${err.message}`;
        render();
      }
    });

    // Cancel
    cancelBtn.addEventListener('click', () => {
      dialog.close();
      state.gpsRefPoint = null;
      state.tool = 'select';
      render();
      renderPanels();
    });

    document.body.append(dialog);
    dialog.showModal();
    updatePreview();
    latInput.focus();
  }

  /** Cache of loaded background/tile HTMLImageElements for pixel sampling. */
  const bgImagePromises = new Map();
  const bgLoadedImages = new Map();

  function loadBgImage(assetId) {
    if (bgImagePromises.has(assetId)) return bgImagePromises.get(assetId);
    const prom = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        bgLoadedImages.set(assetId, img);
        resolve(img);
      };
      img.onerror = reject;
      img.src = assetUrl(assetId);
    });
    bgImagePromises.set(assetId, prom);
    return prom;
  }

  function activeBgTarget() {
    if (!doc || state.visible.background === false) return null;
    const item = activeBackgroundItem();
    if (!item || !item.visible) return null;
    const dims = bgDimensions(item);
    if (!dims) return null;
    return { item, dims };
  }

  function samplePatchSync(v, halfSizeBgPx) {
    const target = activeBgTarget();
    if (!target) return null;
    const { item, dims } = target;
    const scale = item.scale || 1;
    const bx = (v.x - item.dx) / scale;
    const by = (v.y - item.dy) / scale;
    const R = Math.max(8, Math.round(halfSizeBgPx));
    const originBx = Math.round(bx - R);
    const originBy = Math.round(by - R);
    const pw = R * 2;
    const ph = R * 2;

    const c = document.createElement('canvas');
    c.width = pw;
    c.height = ph;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pw, ph);

    let drew = false;
    if (dims.tiles) {
      for (const tile of dims.tiles) {
        if (
          tile.x + tile.width < originBx ||
          tile.x > originBx + pw ||
          tile.y + tile.height < originBy ||
          tile.y > originBy + ph
        ) {
          continue;
        }
        const img = bgLoadedImages.get(tile.asset);
        if (!img) {
          void loadBgImage(tile.asset);
          continue;
        }
        ctx.drawImage(img, tile.x - originBx, tile.y - originBy, tile.width, tile.height);
        drew = true;
      }
    } else if (item.asset) {
      const img = bgLoadedImages.get(item.asset);
      if (!img) {
        void loadBgImage(item.asset);
      } else {
        ctx.drawImage(img, -originBx, -originBy, dims.w, dims.h);
        drew = true;
      }
    }
    if (!drew) return null;
    const data = ctx.getImageData(0, 0, pw, ph).data;
    return { gray: rgbaToGray(data, pw, ph), w: pw, h: ph, originBx, originBy, bx, by, item };
  }

  async function samplePatchAsync(v, halfSizeBgPx) {
    const target = activeBgTarget();
    if (!target) return null;
    const { item, dims } = target;
    const scale = item.scale || 1;
    const bx = (v.x - item.dx) / scale;
    const by = (v.y - item.dy) / scale;
    const R = Math.max(8, Math.round(halfSizeBgPx));
    const originBx = Math.round(bx - R);
    const originBy = Math.round(by - R);
    const pw = R * 2;
    const ph = R * 2;

    if (dims.tiles) {
      const needed = dims.tiles.filter(
        (t) =>
          t.x + t.width >= originBx &&
          t.x <= originBx + pw &&
          t.y + t.height >= originBy &&
          t.y <= originBy + ph,
      );
      await Promise.all(needed.map((t) => loadBgImage(t.asset).catch(() => null)));
    } else if (item.asset) {
      await loadBgImage(item.asset).catch(() => null);
    }
    return samplePatchSync(v, halfSizeBgPx);
  }

  function snapWithInk(v, scene) {
    const p = snapPoint(v, { zoom: canvas.viewport.zoom, ...scene }, state.snap);
    if (p.kind !== null || !state.snap.ink) return p;
    const target = activeBgTarget();
    if (!target) return p;
    const scale = target.item.scale || 1;
    const maxRadiusBg = Math.max(6, Math.min(28, 12 / (canvas.viewport.zoom * scale)));
    const patch = samplePatchSync(v, maxRadiusBg + 4);
    if (!patch) return p;
    const hit = findNearestInkSnap(
      patch.gray,
      patch.w,
      patch.h,
      patch.bx - patch.originBx,
      patch.by - patch.originBy,
      { maxRadiusPx: maxRadiusBg },
    );
    if (!hit) return p;
    return {
      x: target.item.dx + (patch.originBx + hit.x) * scale,
      y: target.item.dy + (patch.originBy + hit.y) * scale,
      kind: 'ink',
    };
  }

  /** Slop: a press that moves less than this (screen px) is a click, for mouse and touch. */
  function updateWandGesture(e, v) {
    const g = state.wandGesture;
    const slop = g.pointerType === 'touch' ? 12 : 6;
    if (!g.drag && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < slop) return;
    g.drag = true;
    const x0 = Math.min(g.start.x, v.x);
    const x1 = Math.max(g.start.x, v.x);
    const y0 = Math.min(g.start.y, v.y);
    const y1 = Math.max(g.start.y, v.y);
    state.draft = [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ];
    state.draftClosed = true;
    scheduleOverlayRender();
  }

  async function finishWandGesture(gesture, v) {
    if (!gesture.drag) {
      if (canWrite) await runMagicWand(gesture.start);
      return;
    }
    await runWandRectangle(gesture.start, v ?? gesture.start);
  }

  /**
   * The corner finder on a rough rectangle drawn with the wand. Its corners always become the
   * draft, and the banner always asks the person to check them: even a confident answer can be
   * wrong, for example when only a part of a row is meant (see findRowCorners).
   */
  async function runWandRectangle(a, b) {
    const x0 = Math.min(a.x, b.x);
    const x1 = Math.max(a.x, b.x);
    const y0 = Math.min(a.y, b.y);
    const y1 = Math.max(a.y, b.y);
    const target = activeBgTarget();
    if (!target) return showBanner(t('wandNoRow'));
    const { item } = target;
    const scale = item.scale || 1;
    const centre = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    const half = Math.max(x1 - x0, y1 - y0) / scale / 2 + 40;
    const patch = await samplePatchAsync(centre, half);
    if (!patch) return showBanner(t('wandNoRow'));
    const toPatch = (p) => ({
      x: (p.x - item.dx) / scale - patch.originBx,
      y: (p.y - item.dy) / scale - patch.originBy,
    });
    const rough = [
      toPatch({ x: x0, y: y0 }),
      toPatch({ x: x1, y: y0 }),
      toPatch({ x: x1, y: y1 }),
      toPatch({ x: x0, y: y1 }),
    ];
    const found = findRowCorners({ data: patch.gray, width: patch.w, height: patch.h }, rough);
    if (!found.corners) {
      state.draft = null;
      return showBanner(t('wandNoRow'));
    }
    state.draft = found.corners.map((c) => ({
      x: item.dx + (patch.originBx + c.x) * scale,
      y: item.dy + (patch.originBy + c.y) * scale,
    }));
    state.draftClosed = true;
    state.wandProposal = { isPair: false, graveCount: 0 };
    setStatus(t('wandProposed'));
    showBanner(t('wandCornerCheck'));
    renderOverlay();
    renderPanels();
  }

  async function runMagicWand(v) {
    const patch = await samplePatchAsync(v, 450);
    if (!patch) {
      showBanner(t('wandNoRow'));
      return;
    }
    const res = detectRowBlockFromPatch(
      patch.gray,
      patch.w,
      patch.h,
      patch.bx - patch.originBx,
      patch.by - patch.originBy,
    );
    if (!res) {
      showBanner(t('wandNoRow'));
      return;
    }
    const scale = patch.item.scale || 1;
    state.draft = res.corners.map((c) => ({
      x: patch.item.dx + (patch.originBx + c.x) * scale,
      y: patch.item.dy + (patch.originBy + c.y) * scale,
    }));
    state.draftClosed = true;
    state.wandProposal = { isPair: res.isPair, graveCount: res.graveCount };
    setStatus(t('wandProposed'));
    renderOverlay();
    renderPanels();
  }

  async function runRoadMagicWand(v) {
    const patch = await samplePatchAsync(v, 450);
    if (!patch) {
      showBanner(t('roadWandNoRoad'));
      return;
    }
    const res = detectRoadFromPatch(
      patch.gray,
      patch.w,
      patch.h,
      patch.bx - patch.originBx,
      patch.by - patch.originBy,
    );
    if (!res) {
      showBanner(t('roadWandNoRoad'));
      return;
    }
    const scale = patch.item.scale || 1;
    state.draft = res.points.map((c) => ({
      x: patch.item.dx + (patch.originBx + c.x) * scale,
      y: patch.item.dy + (patch.originBy + c.y) * scale,
    }));
    state.draftClosed = true;
    const profile = res.profile.map((p) => ({
      x: patch.item.dx + (patch.originBx + p.x) * scale,
      y: patch.item.dy + (patch.originBy + p.y) * scale,
      left: res.left * scale,
      right: res.right * scale,
      confidence: res.confidence,
      locked: false,
    }));
    state.wandProposal = {
      isPair: false,
      graveCount: 0,
      road: true,
      left: res.left * scale,
      right: res.right * scale,
      confidence: res.confidence,
      profile,
    };
    setStatus(t('roadWandProposed'));
    renderOverlay();
    renderPanels();
  }

  /** Center points of other visible, unlocked roads and pathways. */
  function roadCenterCandidates(excludeId) {
    const out = [];
    for (const node of walkElements(doc.documentElement)) {
      if (node.nodeName !== 'path') continue;
      if (!['road', 'pathway'].includes(node.getAttribute('data-kind'))) continue;
      if (node.getAttribute('id') === excludeId) continue;
      const layer = nearestLayer(node);
      if (!layer || state.locked.has(layer) || state.visible[layer] === false) continue;
      out.push(...getPathPoints(node));
    }
    return out;
  }

  /** Snap targets from visible, unlocked geometry (cached per doc revision & tool). */
  function snapScene(excludeId) {
    if (!doc) return { vertices: [], segments: [] };
    const lockedKey = [...state.locked].sort().join(',');
    const visKey = Object.entries(state.visible)
      .filter(([, v]) => v === false)
      .map(([k]) => k)
      .sort()
      .join(',');
    const cacheKey = `${docRevision}|${excludeId ?? ''}|${state.tool}|${lockedKey}|${visKey}`;
    if (snapCache && snapCache.key === cacheKey) return snapCache.result;
    const result = computeSnapScene(excludeId);
    snapCache = { key: cacheKey, result };
    return result;
  }

  function computeSnapScene(excludeId) {
    const vertices = [];
    const segments = [];

    // Collect from polygons and polylines (sections, lines, features)
    for (const node of walkElements(doc.documentElement)) {
      const layer = nearestLayer(node);
      if (!layer || state.locked.has(layer) || state.visible[layer] === false) continue;
      if (node.getAttribute('id') === excludeId) continue;
      if (node.nodeName !== 'polygon' && node.nodeName !== 'polyline') continue;
      const pts = getPoints(node);
      vertices.push(...pts);
      for (let i = 0; i < pts.length; i++) {
        segments.push({ a: pts[i], b: pts[(i + 1) % pts.length] });
      }
    }

    // Collect from roads and pathways (paths) - only for road/pathway tools
    if (state.tool === 'road' || state.tool === 'pathway') {
      for (const node of walkElements(doc.documentElement)) {
        if (node.nodeName !== 'path') continue;
        const kind = node.getAttribute('data-kind');
        if (!['road', 'pathway'].includes(kind)) continue;

        const layer = nearestLayer(node);
        if (!layer || state.locked.has(layer) || state.visible[layer] === false) continue;
        if (node.getAttribute('id') === excludeId) continue;

        const pts = getPathPoints(node);
        vertices.push(...pts);

        // Add segments between consecutive points (not looping like polygon)
        for (let i = 0; i < pts.length - 1; i++) {
          segments.push({ a: pts[i], b: pts[i + 1] });
        }
      }
    }

    return { vertices, segments };
  }

  function nearestLayer(node) {
    let n = node;
    while (n && n.nodeType === 1) {
      if (n.getAttribute('data-layer')) return n.getAttribute('data-layer');
      n = n.parentNode;
    }
    return null;
  }

  // Keyboard.

  /** @param {KeyboardEvent} e */
  function onKey(e) {
    const typing =
      e.target instanceof HTMLElement &&
      (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable);
    // Ctrl+S (Cmd+S) saves the draft, also while typing: leaving the field saves its value first.
    // The browser's own save dialog is always suppressed.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (e.target instanceof Element && e.target.closest('dialog')) return;
      if (typing) e.target.blur();
      void openSaveDraft();
      return;
    }
    // Letter shortcuts must not fire while someone types in a field.
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key;
    if (mod && key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      undo();
      return;
    }
    if (mod && (key.toLowerCase() === 'y' || (key.toLowerCase() === 'z' && e.shiftKey))) {
      e.preventDefault();
      redo();
      return;
    }
    if (key === ' ') {
      state.spaceDown = true;
      canvas.setSpacePan(true);
      e.preventDefault();
      return;
    }
    if (key === 'Escape') {
      if (state.draft || state.pendingPoint || state.pendingGrave) {
        state.draft = null;
        state.draftClosed = false;
        state.pendingPoint = null;
        state.pendingGrave = null;
        renderOverlay();
        renderPanels();
      } else {
        state.selection = null;
        state.vertex = null;
        render();
        renderPanels();
      }
      return;
    }
    if (key === 'Enter' && state.draft) {
      closeDraft();
      return;
    }
    if (key === 'Delete' || key === 'Backspace') {
      e.preventDefault();
      deleteSelection();
      return;
    }
    if (key === '+' || key === '=') {
      canvas.setZoom(canvas.viewport.zoom * 1.25);
      e.preventDefault();
      return;
    }
    if (key === '-' || key === '_') {
      canvas.setZoom(canvas.viewport.zoom / 1.25);
      e.preventDefault();
      return;
    }
    // Shift+S first: it must not select the section tool.
    if (!mod && !e.altKey && e.shiftKey && key === LOCAL_DRAFT_KEY) {
      downloadLocalDraft();
      return;
    }
    const hotTool = !mod && !e.altKey && key.length === 1 ? toolForKey(key) : null;
    if (hotTool) {
      setTool(hotTool);
      return;
    }
    if (key.startsWith('Arrow') && state.selection) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
      const d = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      }[key];
      nudge(d[0], d[1]);
    }
  }
  function onKeyUp(e) {
    if (e.key === ' ') {
      state.spaceDown = false;
      canvas.setSpacePan(false);
    }
  }

  function nudge(dx, dy) {
    if (!canWrite) return;
    const selected = resolve(doc, state.selection);
    if (selected?.closest?.('g[data-layer="background"]') && !canMoveBackground()) {
      showBanner(t('layerMoveLock'));
      return;
    }
    if (
      selected &&
      ['road', 'pathway'].includes(selected.getAttribute('data-kind')) &&
      !isRoadEditable(selected.getAttribute('data-kind'))
    ) {
      return;
    }
    if (
      selected &&
      ['road', 'pathway'].includes(selected.getAttribute('data-kind')) &&
      state.vertex !== null
    ) {
      const points = getPathPoints(selected);
      if (!points[state.vertex]) return;
      points[state.vertex] = {
        x: points[state.vertex].x + dx,
        y: points[state.vertex].y + dy,
      };
      const profile = parseRoadProfile(selected, getPathPoints(selected));
      profile[state.vertex] = {
        ...(profile[state.vertex] ?? { left: 4, right: 4, confidence: 1, locked: false }),
        x: points[state.vertex].x,
        y: points[state.vertex].y,
      };
      const curves = parseRoadEdgeCurves(selected, points.length - 1);
      commitWithCascade(
        setRoadGeometryCommand(
          doc,
          state.selection,
          { points, profile, curves },
          'Siirrä tien keskipistettä',
          `road-center:${state.selection}:${state.vertex}`,
        ),
        state.selection,
        { mergeSync: state.selection },
      );
      return;
    }
    if (state.vertex !== null) {
      const pts = getPoints(resolve(doc, state.selection));
      const p = pts[state.vertex];
      commitWithCascade(
        moveVertexCommand(
          doc,
          state.selection,
          state.vertex,
          { x: p.x + dx, y: p.y + dy },
          `nudge-v:${state.selection}:${state.vertex}`,
        ),
        state.selection,
        { mergeSync: state.selection },
      );
    } else {
      commitWithCascade(
        moveElementCommand(doc, state.selection, dx, dy, `nudge-e:${state.selection}`),
        state.selection,
        {
          mergeSync: state.selection,
        },
      );
    }
  }

  function deleteSelection() {
    if (!canWrite || !state.selection) return;
    const node = resolve(doc, state.selection);
    if (
      node &&
      ['road', 'pathway'].includes(node.getAttribute('data-kind')) &&
      !isRoadEditable(node.getAttribute('data-kind'))
    ) {
      return;
    }
    if (
      node &&
      ['road', 'pathway'].includes(node.getAttribute('data-kind')) &&
      state.vertex !== null
    ) {
      const points = getPathPoints(node);
      if (points.length <= 2) {
        showBanner(t('roadNeedsPoints'));
        return;
      }
      if (!points[state.vertex]) return;
      const oldPointCount = points.length;
      points.splice(state.vertex, 1);
      const oldProfile = parseRoadProfile(node, getPathPoints(node));
      oldProfile.splice(state.vertex, 1);
      const curves = parseRoadEdgeCurves(node, oldPointCount - 1);
      if (state.vertex === 0) {
        curves.left.splice(0, 1);
        curves.right.splice(0, 1);
      } else if (state.vertex >= points.length) {
        curves.left.splice(curves.left.length - 1, 1);
        curves.right.splice(curves.right.length - 1, 1);
      } else {
        curves.left.splice(state.vertex - 1, 2, null);
        curves.right.splice(state.vertex - 1, 2, null);
      }
      try {
        commit(
          setRoadGeometryCommand(
            doc,
            state.selection,
            { points, profile: oldProfile, curves },
            'Poista tien keskipiste',
          ),
        );
        state.vertex = null;
        render();
        renderPanels();
      } catch (err) {
        showBanner(err.message);
      }
      return;
    }
    if (state.vertex !== null && node?.nodeName === 'polygon') {
      try {
        commit(deleteVertexCommand(doc, state.selection, state.vertex));
        state.vertex = null;
      } catch (err) {
        showBanner(err.message);
      }
      return;
    }
    commit(removeElementCommand(doc, state.selection));
    state.selection = null;
    state.vertex = null;
    render();
  }

  function setTool(tool) {
    if ((tool === 'road' || tool === 'roadwand') && !isRoadEditable('road')) {
      showBanner(t('layerLocked'));
      return;
    }
    if (tool === 'pathway' && !isRoadEditable('pathway')) {
      showBanner(t('layerLocked'));
      return;
    }
    state.tool = tool;
    aiMapping.onToolChange(tool);
    state.selectedHandle = null;
    state.draft = null;
    state.pendingPoint = null;
    state.pendingGrave = null;
    collaborativeIndicator.setAction(`Tool: ${tool}`);
    renderPanels();
    renderOverlay();
    toolbar
      .querySelectorAll('[data-tool]')
      .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
  }

  /** Section list and "zoom to section": fits the view to one section so its lines can be traced. */
  function sectionZoomControl() {
    const collator = new Intl.Collator('fi', { numeric: true, sensitivity: 'base' });
    const labels = doc
      ? [
          ...new Set(
            Array.from(doc.getElementsByTagName('*'))
              .filter((n) => n.getAttribute('data-kind') === 'section')
              .map((n) => n.getAttribute('data-section')?.trim() ?? '')
              .filter(Boolean),
          ),
        ].sort(collator.compare)
      : [];
    const select = el(
      'select',
      { 'aria-label': t('sectionPick'), 'data-section-select': '' },
      labels.map((label) =>
        el('option', {
          value: label,
          text: label,
          selected: state.activeSection === label ? '' : undefined,
        }),
      ),
    );
    return el('span', { class: 'section-zoom' }, [
      el('div', { class: 'toolbar-tool-group' }, [
        el('button', {
          type: 'button',
          'data-zoom-section': '',
          text: t('zoomToSection'),
          disabled: labels.length ? undefined : '',
          onclick: () => zoomToSection(select.value, false),
        }),
        el('button', {
          type: 'button',
          'data-focus-section': '',
          text: state.focusedSection ? t('unfocusSection') : t('focusSection'),
          disabled: labels.length ? undefined : '',
          'aria-pressed': String(!!state.focusedSection),
          onclick: () => toggleSectionFocus(select.value),
        }),
      ]),
      select,
    ]);
  }

  /** @param {string} label @param {boolean} [autoFocus] */
  function zoomToSection(label, autoFocus = false) {
    if (!label || !canvas.layers.querySelector) return;
    const node = Array.from(canvas.layers.querySelectorAll('[data-kind="section"]')).find(
      (n) => n.getAttribute('data-section') === label,
    );
    if (!node || typeof node.getBBox !== 'function') return;
    const b = node.getBBox();
    if (b.width === 0 || b.height === 0) return;
    state.activeSection = label;
    canvas.fit({ minX: b.x, minY: b.y, maxX: b.x + b.width, maxY: b.y + b.height });
    if (autoFocus && state.focusedSection !== label) {
      toggleSectionFocus(label);
    }
    updateStatus();
  }

  /** @param {string} section */
  function toggleSectionFocus(section) {
    if (state.focusedSection === section) {
      state.focusedSection = null;
    } else {
      state.focusedSection = section;
    }
    updateLayerVisibility();
    renderPanels();
  }

  /** Update layer visibility based on focused section */
  function updateLayerVisibility() {
    if (!state.focusedSection) {
      // Show all layers
      canvas.layers.querySelectorAll('[data-layer]').forEach((layer) => {
        layer.classList.remove('sm-hidden');
      });
      return;
    }

    // Hide non-row/grave layers, show only rows/graves/features in focused section
    const focusedSection = state.focusedSection;
    canvas.layers.querySelectorAll('[data-layer]').forEach((layer) => {
      const layerKind = layer.getAttribute('data-layer');

      if (layerKind === 'sections') {
        // Hide the section layer but keep focused section visible
        layer.classList.add('sm-hidden');
        return;
      }

      if (['rows', 'lines', 'graves'].includes(layerKind)) {
        // Show rows and graves but hide ones not in focused section
        layer.classList.remove('sm-hidden');
        layer.querySelectorAll('[data-section]').forEach((el) => {
          const section = el.getAttribute('data-section');
          if (section !== focusedSection) {
            el.classList.add('sm-hidden');
          } else {
            el.classList.remove('sm-hidden');
          }
        });
        return;
      }

      // Show other layers (buildings, features, etc)
      layer.classList.remove('sm-hidden');
    });
  }

  // Panels.

  function renderPanels() {
    renderToolbar();
    renderLayers();
    updateLayerVisibility();
    renderRight();
    renderFloatingRowForm();
    updateStatus();
  }

  function renderFloatingRowForm() {
    const isRowDraft =
      state.draftClosed && Boolean(state.draft) && (state.tool === 'line' || state.tool === 'wand');
    if (!isRowDraft) {
      floatingRowForm.hidden = true;
      floatingRowForm.replaceChildren();
      return;
    }
    floatingRowForm.hidden = false;
    floatingRowForm.replaceChildren(panels.draftForm());
    positionFloatingRowForm();
    floatingRowForm.querySelector('input')?.focus();
  }

  function positionFloatingRowForm() {
    if (floatingRowForm.hidden || !state.draft?.length) return;
    const anchor = state.draft[state.draft.length - 1];
    const point = toScreen(canvas.viewport, anchor.x, anchor.y);
    const width = Math.min(240, stage.clientWidth - 16);
    floatingRowForm.style.width = `${width}px`;
    floatingRowForm.style.left = `${Math.max(
      8,
      Math.min(point.x + 12, stage.clientWidth - width - 8),
    )}px`;
    floatingRowForm.style.top = `${Math.max(8, Math.min(point.y + 12, stage.clientHeight - 210))}px`;
  }

  function renderToolbar() {
    toolbar.replaceChildren(
      toolButton('select', t('toolSelect'), {
        'aria-pressed': String(state.tool === 'select'),
        onclick: () => setTool('select'),
      }),
      toolButton('section', t('toolSection'), {
        'aria-pressed': String(state.tool === 'section'),
        disabled: canWrite ? undefined : '',
        onclick: () => setTool('section'),
      }),
      el('div', { class: 'toolbar-tool-group' }, [
        toolButton('line', t('toolLine'), {
          'aria-pressed': String(state.tool === 'line'),
          disabled: canWrite ? undefined : '',
          onclick: () => setTool('line'),
        }),
        toolButton('wand', t('toolWand'), {
          'aria-pressed': String(state.tool === 'wand'),
          disabled: canWrite ? undefined : '',
          onclick: () => setTool('wand'),
        }),
      ]),
      aiMapping.button,
      toolbarDropdown(t('toolRoad'), [
        ['roadwand', 'toolRoadWand'],
        ['road', 'toolRoad'],
        ['pathway', 'toolPathway'],
      ]),
      el('div', { class: 'toolbar-tool-group feature-tool-group' }, [
        toolButton('feature', t('toolFeature'), {
          'aria-pressed': String(state.tool === 'feature'),
          disabled: canWrite ? undefined : '',
          onclick: () => setTool('feature'),
        }),
        el(
          'select',
          {
            'aria-label': t('featureKind'),
            disabled: canWrite ? undefined : '',
            onchange: (e) => {
              state.featureKind = e.target.value;
              setTool('feature');
            },
          },
          FEATURE_TOOL_KINDS.map((k) =>
            el('option', {
              value: k.kind,
              text: t(k.labelKey),
              selected: state.featureKind === k.kind ? '' : undefined,
            }),
          ),
        ),
      ]),
      sectionZoomControl(),
      el('button', {
        type: 'button',
        text: t('undo'),
        disabled: history.canUndo() ? undefined : '',
        onclick: undo,
      }),
      el('button', {
        type: 'button',
        text: t('redo'),
        disabled: history.canRedo() ? undefined : '',
        onclick: redo,
      }),
      el('span', { class: 'spacer' }),
      toolbarDropdown(
        t('calibration'),
        [
          ['scale', 'toolScale'],
          ['north', 'toolNorth'],
          ['gps', 'toolGPS'],
        ],
        'calibration-dropdown',
      ),
      el('button', {
        type: 'button',
        text: '⬇️ Export',
        title: 'Export map as sigma file',
        onclick: () => {
          currentExportDialog = createExportDialog(base, ctx.graveyardName || 'Graveyard');
          document.body.appendChild(currentExportDialog);
          currentExportDialog.showModal();
        },
      }),
      el('button', {
        type: 'button',
        text: '⬆️ Import',
        title: 'Import map from sigma file',
        disabled: canWrite ? undefined : '',
        onclick: () => {
          currentImportDialog = createImportDialog(base, ctx.graveyardName || 'Graveyard', {
            onImportStart: () => {
              console.log('Import started');
            },
            onConflicts: (response) => {
              console.log('Conflicts detected:', response);
              showConflictResolver(
                createConflictResolver(base, response.import_session_id, response.conflicts, {
                  onResolved: (finalResponse) => {
                    console.log('Import complete:', finalResponse);
                    document.location.reload();
                  },
                  onError: (error) => {
                    console.error('Conflict resolution error:', error);
                  },
                  onCancel: () => {
                    console.log('Conflict resolution cancelled');
                  },
                }),
              );
            },
            onSuccess: (response) => {
              console.log('Import successful:', response);
              document.location.reload();
            },
            onError: (error) => {
              console.error('Import error:', error);
            },
          });
          document.body.appendChild(currentImportDialog);
          showImportDialog(currentImportDialog);
        },
      }),
      el('button', {
        type: 'button',
        text: t('previewWorking'),
        onclick: openPreview,
      }),
      el(
        'button',
        {
          type: 'button',
          title: `${t('draftSaveLocal')} (${LOCAL_DRAFT_HINT})`,
          text: t('draftSaveLocal'),
          onclick: downloadLocalDraft,
        },
        [keyHint(LOCAL_DRAFT_HINT)].filter(Boolean),
      ),
      el(
        'button',
        {
          type: 'button',
          title: `${t('draftSave')} (${SAVE_DRAFT_HINT})`,
          text: t('draftSave'),
          disabled: canWrite ? undefined : '',
          onclick: openSaveDraft,
        },
        [keyHint(SAVE_DRAFT_HINT)].filter(Boolean),
      ),
      el('button', {
        type: 'button',
        class: 'primary',
        text: t('publish'),
        disabled: canWrite ? undefined : '',
        onclick: openPublish,
      }),
    );
  }

  function toolbarDropdown(label, tools, className = '') {
    return el('details', { class: `toolbar-dropdown ${className}`.trim() }, [
      el('summary', {
        text: label,
        title: tools.some(([tool]) => tool === 'road') ? `${label} (R)` : undefined,
      }),
      el(
        'div',
        { class: 'toolbar-dropdown-menu' },
        tools.map(([tool, labelKey]) =>
          toolButton(tool, t(labelKey), {
            'aria-pressed': String(state.tool === tool),
            disabled:
              canWrite &&
              (tool === 'road' || tool === 'roadwand'
                ? isRoadEditable('road')
                : tool === 'pathway'
                  ? isRoadEditable('pathway')
                  : true)
                ? undefined
                : '',
            onclick: (event) => {
              event.currentTarget.closest('details')?.removeAttribute('open');
              setTool(tool);
            },
          }),
        ),
      ),
    ]);
  }

  function fitAll() {
    const vb = (doc?.documentElement.getAttribute('viewBox') ?? '0 0 1000 1000')
      .split(/\s+/)
      .map(Number);
    canvas.fit({ minX: vb[0], minY: vb[1], maxX: vb[0] + vb[2], maxY: vb[1] + vb[3] });
  }

  function renderLayers() {
    const items = [
      el('li', { class: 'layer-header', 'aria-hidden': 'true' }, [
        el('span', { class: 'layer-header-controls', text: '👁' }),
        el('span', { class: 'layer-header-controls', text: '✋' }),
        el('span', { class: 'layer-header-controls', text: '🔒' }),
      ]),
    ];
    for (const layer of doc.documentElement.childNodes) {
      if (layer.nodeType !== 1 || !layer.getAttribute('data-layer')) continue;
      const kind = layer.getAttribute('data-layer');
      if (kind === 'graves') continue;
      items.push(
        el('li', { class: 'layer-row' }, [
          el('div', { class: 'layer-controls' }, [
            el('input', {
              type: 'checkbox',
              checked: state.visible[kind] ? '' : undefined,
              'aria-label': t('layerVisible'),
              title: t('layerVisible'),
              onchange: (e) => {
                state.visible[kind] = e.target.checked;
                render();
              },
            }),
            el('input', {
              type: 'checkbox',
              checked: state.moveLocked.has(kind) ? '' : undefined,
              'aria-label': t('layerMoveLock'),
              title: t('layerMoveLock'),
              onchange: (e) => {
                e.target.checked ? state.moveLocked.add(kind) : state.moveLocked.delete(kind);
                render();
                renderLayers();
              },
            }),
            el('input', {
              type: 'checkbox',
              checked: state.locked.has(kind) ? '' : undefined,
              'aria-label': t('layerEditLock'),
              title: t('layerEditLock'),
              onchange: (e) => {
                e.target.checked ? state.locked.add(kind) : state.locked.delete(kind);
                render();
                renderLayers();
              },
            }),
            el('button', {
              type: 'button',
              'aria-label': t('layerUp'),
              title: t('layerUp'),
              disabled: canWrite ? undefined : '',
              text: '▲',
              onclick: () => moveLayer(kind, -1),
            }),
            el('button', {
              type: 'button',
              'aria-label': t('layerDown'),
              title: t('layerDown'),
              disabled: canWrite ? undefined : '',
              text: '▼',
              onclick: () => moveLayer(kind, 1),
            }),
          ]),
          el('span', { class: 'layer-name' }, [layer.getAttribute('data-name') || kind]),
          ...(kind === 'sections'
            ? [
                el('label', { class: 'toggle', title: t('groupSections') }, [
                  el('input', {
                    type: 'checkbox',
                    checked: state.groupMoveSections ? '' : undefined,
                    disabled: canWrite && !state.locked.has('sections') ? undefined : '',
                    onchange: (e) => {
                      state.groupMoveSections = e.target.checked;
                    },
                  }),
                  ' ' + t('groupSections'),
                ]),
              ]
            : []),
        ]),
      );
    }
    const bgItems = listBackgroundItems(doc);
    const activeBg = activeBackgroundItem();
    const bgField = (name, label, value) =>
      el('label', {}, [
        label,
        el('input', {
          type: 'number',
          step: '0.5',
          value,
          disabled: canWrite && activeBg && canMoveBackground() ? undefined : '',
          onchange: (e) => {
            if (!activeBg) return;
            if (!canMoveBackground()) {
              showBanner(t('layerMoveLock'));
              renderPanels();
              return;
            }
            commit(
              bgPlacementCommand(doc, activeBg.id, {
                [name]: String(Number(e.target.value)),
              }),
            );
          },
        }),
      ]);

    const bgRows = bgItems.map((item, idx) => {
      const isSelected = activeBg && activeBg.id === item.id;
      const dims = item.tileset ? state.bgTilesets.get(item.tileset) : null;
      const titleText =
        item.name || dims?.name || (item.tileset ? 'Tileset' : `Background ${idx + 1}`);
      const badge = dims ? ` (${t('backgroundTilesetBadge', { n: dims.tiles.length })})` : '';
      return el('li', { class: isSelected ? 'bg-item active' : 'bg-item' }, [
        el('label', { class: 'bg-item-vis' }, [
          el('input', {
            type: 'checkbox',
            'aria-label': `${t('layerVisible')}: ${titleText}`,
            checked: item.visible ? '' : undefined,
            disabled: canWrite ? undefined : '',
            onchange: (e) =>
              commit(
                updateBackgroundItemCommand(doc, item.id, {
                  'data-visible-default': e.target.checked ? 'true' : 'false',
                }),
              ),
          }),
        ]),
        el('button', {
          type: 'button',
          class: 'bg-item-select',
          text: `${titleText}${badge}`,
          onclick: () => {
            state.activeBg = item.id;
            render();
            renderPanels();
          },
        }),
        item.id
          ? el('button', {
              type: 'button',
              class: 'bg-item-act',
              'aria-label': t('layerDown'),
              text: '↓',
              disabled: canWrite && idx > 0 ? undefined : '',
              onclick: () => {
                const cmd = reorderBackgroundItemCommand(doc, item.id, -1);
                if (cmd) commit(cmd);
              },
            })
          : '',
        item.id
          ? el('button', {
              type: 'button',
              class: 'bg-item-act',
              'aria-label': t('layerUp'),
              text: '↑',
              disabled: canWrite && idx < bgItems.length - 1 ? undefined : '',
              onclick: () => {
                const cmd = reorderBackgroundItemCommand(doc, item.id, 1);
                if (cmd) commit(cmd);
              },
            })
          : '',
        el('button', {
          type: 'button',
          class: 'bg-item-act',
          'aria-label': t('backgroundDelete'),
          text: '×',
          disabled: canWrite ? undefined : '',
          onclick: () => {
            commit(removeBackgroundItemCommand(doc, item.id));
            if (state.activeBg === item.id) state.activeBg = undefined;
            render();
            renderPanels();
          },
        }),
      ]);
    });

    const infoIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    infoIcon.setAttribute('viewBox', '0 0 20 20');
    infoIcon.setAttribute('width', '16');
    infoIcon.setAttribute('height', '16');
    infoIcon.setAttribute('aria-hidden', 'true');
    const infoCircle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    infoCircle.setAttribute('cx', '10');
    infoCircle.setAttribute('cy', '10');
    infoCircle.setAttribute('r', '8.5');
    infoCircle.setAttribute('fill', 'none');
    infoCircle.setAttribute('stroke', 'currentColor');
    infoCircle.setAttribute('stroke-width', '1.5');
    const infoDot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    infoDot.setAttribute('cx', '10');
    infoDot.setAttribute('cy', '6.2');
    infoDot.setAttribute('r', '1.1');
    infoDot.setAttribute('fill', 'currentColor');
    const infoStem = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    infoStem.setAttribute('d', 'M10 9.2v5.3');
    infoStem.setAttribute('stroke', 'currentColor');
    infoStem.setAttribute('stroke-width', '1.7');
    infoStem.setAttribute('stroke-linecap', 'round');
    infoIcon.append(infoCircle, infoDot, infoStem);

    left.replaceChildren(
      el('h2', { text: t('layers') }),
      el('ul', { class: 'layers' }, items),
      el('div', { class: 'bg-heading' }, [
        el('h2', { text: t('background') }),
        el(
          'button',
          {
            type: 'button',
            class: 'icon-btn',
            'aria-label': t('sigmaInfoAria'),
            title: t('sigmaInfoTitle'),
            onclick: openSigmaInfoDialog,
          },
          [infoIcon],
        ),
      ]),
      el('label', { class: 'button' }, [
        t('uploadBackground'),
        el('input', {
          type: 'file',
          accept: 'image/png,image/jpeg,image/webp,.sigma,application/zip',
          hidden: '',
          disabled: canWrite ? undefined : '',
          onchange: onBackgroundPicked,
        }),
      ]),
      bgRows.length > 0
        ? el('ul', { class: 'bg-list' }, bgRows)
        : el('p', { class: 'hint', text: t('backgroundEmpty') }),
      ...(activeBg
        ? [
            el('label', {}, [
              t('backgroundOpacity'),
              el('input', {
                type: 'range',
                min: '0',
                max: '1',
                step: '0.05',
                value: String(activeBg.opacity),
                disabled: canWrite ? undefined : '',
                oninput: (e) => {
                  const targetNode = activeBg.id
                    ? resolve(doc, activeBg.id)
                    : resolve(doc, { layer: 'background' });
                  targetNode?.setAttribute('data-opacity', e.target.value);
                  render();
                },
                onchange: (e) =>
                  commit(
                    updateBackgroundItemCommand(doc, activeBg.id, {
                      'data-opacity': e.target.value,
                    }),
                  ),
              }),
            ]),
            bgField('data-dx', t('alignDx'), String(activeBg.dx)),
            bgField('data-dy', t('alignDy'), String(activeBg.dy)),
            bgField('data-scale', t('alignScale'), String(activeBg.scale)),
            el('p', { class: 'hint', text: t('alignHint') }),
          ]
        : []),
    );
    if (doc) {
      const overlaps = findOverlaps(doc);
      const runSnap = (kind) => {
        const cmd = snapNearbyCornersCommand(doc, { kind, threshold: state.snapThreshold });
        if (cmd.changedCount > 0) {
          commit(cmd);
          showBanner(t('snapDone', { n: cmd.changedCount }));
        } else {
          showBanner(t('snapNone'));
        }
      };
      left.append(
        el('h3', { text: t('overlapTitle') }),
        el('p', {
          class: 'hint',
          text: t('overlapSummary', {
            sections: overlaps.sectionOverlaps.length,
            lines: overlaps.lineOverlaps.length,
          }),
        }),
        el('label', {}, [
          t('snapThreshold'),
          el('input', {
            type: 'number',
            min: '0.5',
            step: '0.5',
            value: String(state.snapThreshold),
            onchange: (e) => {
              state.snapThreshold = Math.max(0.5, Number(e.target.value) || 15);
            },
          }),
        ]),
        el('button', {
          type: 'button',
          text: t('snapSections'),
          disabled: canWrite ? undefined : '',
          onclick: () => runSnap('section'),
        }),
        el('button', {
          type: 'button',
          text: t('snapRows'),
          disabled: canWrite ? undefined : '',
          onclick: () => runSnap('line'),
        }),
        el('button', {
          type: 'button',
          text: 'Migrate all',
          disabled: canWrite ? undefined : '',
          onclick: () => {
            const migration = migrateLegacySplitRowsCommand(doc);
            if (migration.migratedCount === 0) {
              showBanner('No legacy split rows found');
              return;
            }
            commit(migration);
            state.selection = null;
            state.selectedRow = null;
            state.graves = [];
            showBanner(`Migrated ${migration.migratedCount} legacy split row(s)`);
          },
        }),
      );
    }

    const existing = [...left.children];
    const overlapIndex = existing.findIndex((child) => child.nodeName === 'H3');
    const splitIndex = overlapIndex >= 0 ? overlapIndex : existing.length;
    const layersPanel = el('div', { class: 'left-layers-panel' }, existing.slice(0, 2));
    const backgroundPanel = el(
      'div',
      { class: 'left-background-panel' },
      existing.slice(2, splitIndex),
    );
    const commandsPanel = el('div', { class: 'left-commands-panel' }, existing.slice(splitIndex));
    left.replaceChildren(layersPanel, backgroundPanel, commandsPanel);
    drawers.decorateLeftPanel();
  }

  function moveLayer(kind, delta) {
    const layers = [...doc.documentElement.childNodes].filter(
      (n) => n.nodeType === 1 && n.getAttribute('data-layer'),
    );
    const a = layers.find((n) => n.getAttribute('data-layer') === kind);
    const sorted = layers
      .slice()
      .sort(
        (x, y) =>
          Number(x.getAttribute('data-sort') ?? 0) - Number(y.getAttribute('data-sort') ?? 0),
      );
    const i = sorted.indexOf(a);
    const j = i + delta;
    if (j < 0 || j >= sorted.length) return;
    const b = sorted[j];
    const sa = a.getAttribute('data-sort') ?? String(i);
    const sb = b.getAttribute('data-sort') ?? String(j);
    commit(
      composite(t('layerUp'), [
        setAttributesCommand(
          doc,
          { layer: a.getAttribute('data-layer') },
          { 'data-sort': sb },
          'sort',
        ),
        setAttributesCommand(
          doc,
          { layer: b.getAttribute('data-layer') },
          { 'data-sort': sa },
          'sort',
        ),
      ]),
    );
  }

  function graveEditingPanel(rowNode) {
    const graveCount = parseInt(rowNode.getAttribute('data-grave-count') || 0, 10);
    if (graveCount === 0) {
      return el('p', { text: t('graveNoRow'), class: 'info' });
    }

    const widths = loadGraveWidthsFromRow(rowNode, graveCount);
    const panelContents = [
      el('h3', { text: t('graveEditTitle') }),
      el('p', { class: 'hint', text: t('graveLinkedHint') }),
    ];

    // Show grave controls
    const graveListDiv = el('div', { class: 'grave-list' });
    state.graves.forEach((grave, idx) => {
      const currentWidth = widths[idx] || 2.1;
      const graveItem = el('div', { class: 'grave-item' }, [
        el('label', {}, [
          t('gravePlace') + ` ${grave.place}:`,
          el('input', {
            type: 'number',
            min: '1.5',
            max: '4.0',
            step: '0.05',
            value: String(currentWidth),
            class: 'grave-width-input',
            onchange: (e) => {
              const newWidth = Math.max(1.5, Math.min(4.0, Number(e.target.value)));
              widths[idx] = newWidth;
              renderGraves();
              commit(
                setAttributesCommand(doc, state.selectedRow, {
                  'data-grave-widths': widths.join(','),
                }),
                { mergeSync: state.selectedRow },
              );
            },
          }),
        ]),
      ]);
      graveListDiv.append(graveItem);
    });
    panelContents.push(graveListDiv);

    return el('div', { class: 'grave-editing-panel' }, panelContents);
  }

  function renderRight() {
    const children = [el('h2', { text: t('selected') })];
    if (state.tool === 'section' && state.draft) {
      children.push(sectionLabelForm());
    } else if (state.draft || state.pendingPoint || state.pendingGrave) {
      const form = panels.draftForm();
      const rowDraft = state.draft && (state.tool === 'line' || state.tool === 'wand');
      if (form && !rowDraft) children.push(form);
    } else if (state.selection && resolve(doc, state.selection)) {
      const node = resolve(doc, state.selection);
      children.push(el('p', { text: `${node.nodeName} #${state.selection}` }));
      if (panels.isRow(node)) {
        children.push(...panels.rowPanel(node));
        // Add grave editing panel
        if (canWrite) children.push(graveEditingPanel(node));
      } else if (panels.isFeature(node)) {
        children.push(...panels.featurePanel(node));
      }
      if (['road', 'pathway'].includes(node.getAttribute('data-kind'))) {
        children.push(roadCurvePanel(node));
      }
      if (
        (node.nodeName === 'polygon' || isCurvedShape(node)) &&
        !['line', 'row'].includes(node.getAttribute('data-kind'))
      ) {
        children.push(shapeCurvePanel(node));
      }
      if (supportsNotes(node)) children.push(noteEditor(node));
      if (
        (node.nodeName === 'polygon' || isCurvedShape(node)) &&
        node.getAttribute('data-kind') === 'section'
      ) {
        children.push(relabelForm(node));
      }
      if (node.nodeName === 'path' && canWrite) {
        children.push(convertForm());
      }
      if ((node.nodeName === 'polygon' || isCurvedShape(node)) && state.vertex !== null) {
        const shapePoints = isCurvedShape(node) ? getClosedShapePoints(node) : getPoints(node);
        const p = shapePoints[state.vertex];
        if (!p) {
          state.vertex = null;
          children.push(el('p', { text: t('error'), class: 'error' }));
        } else {
          children.push(
            el('div', { class: 'precision' }, [
              el('label', {}, [
                t('vertexX'),
                el('input', {
                  type: 'number',
                  step: '0.01',
                  value: String(p.x),
                  disabled: canWrite ? undefined : '',
                  onchange: (e) =>
                    commit(
                      moveVertexCommand(doc, state.selection, state.vertex, {
                        x: Number(e.target.value),
                        y: p.y,
                      }),
                    ),
                }),
              ]),
              el('label', {}, [
                t('vertexY'),
                el('input', {
                  type: 'number',
                  step: '0.01',
                  value: String(p.y),
                  disabled: canWrite ? undefined : '',
                  onchange: (e) =>
                    commit(
                      moveVertexCommand(doc, state.selection, state.vertex, {
                        x: p.x,
                        y: Number(e.target.value),
                      }),
                    ),
                }),
              ]),
              el('button', {
                type: 'button',
                text: t('deleteSelected') + ' (kärki)',
                disabled: canWrite && shapePoints.length > 3 ? undefined : '',
                onclick: () => deleteSelection(),
              }),
            ]),
          );
        }
      }
      children.push(
        el('button', {
          type: 'button',
          text: t('deleteSelected'),
          disabled: canWrite ? undefined : '',
          onclick: () => deleteSelection(),
        }),
      );
    } else {
      children.push(el('p', { text: t('selectSomething') }));
    }
    const propertiesPanel = el('div', { class: 'right-properties-panel' }, children);
    const notesPanel = el('div', { class: 'notes-panel' }, [notesList()]);
    const validationPanel = el('div', { class: 'validation-panel' }, [
      el('h2', { text: t('validation') }),
      validationBox(),
    ]);
    right.replaceChildren(propertiesPanel, notesPanel, validationPanel);
    drawers.decorateRightPanel();
  }

  function supportsNotes(node) {
    return (
      (node?.nodeName === 'polygon' || isCurvedShape(node)) &&
      NOTE_POLYGON_KINDS.has(node.getAttribute('data-kind'))
    );
  }

  function roadCurvePanel(node) {
    const points = getPathPoints(node);
    const curves = parseRoadEdgeCurves(node, Math.max(0, points.length - 1));
    const editable = isRoadEditable(node.getAttribute('data-kind'));
    const buttons = [];
    if (editable && state.vertex !== null && state.vertex > 0 && state.vertex < points.length - 1) {
      buttons.push(
        el('button', {
          type: 'button',
          text: t('roadSplitAtPoint'),
          onclick: () => {
            try {
              commit(splitRoadAtCenterPointCommand(doc, node.getAttribute('id'), state.vertex));
              state.vertex = null;
              state.selectedHandle = null;
              render();
              renderPanels();
            } catch (err) {
              showBanner(err.message);
            }
          },
        }),
      );
    }
    for (const side of ['left', 'right']) {
      curves[side].forEach((curve, index) => {
        if (!curve) return;
        buttons.push(
          el('button', {
            type: 'button',
            text: t('roadSideStraight', { side: t(`roadSide.${side}`), n: index + 1 }),
            disabled: editable ? undefined : '',
            onclick: () => {
              const next = structuredClone(curves);
              next[side][index] = null;
              commit(
                setAttributesCommand(
                  doc,
                  node.getAttribute('id'),
                  { 'data-road-edge-curves': serializeRoadEdgeCurves(next) },
                  t('roadStraight'),
                ),
              );
            },
          }),
        );
      });
    }
    if (!buttons.length) {
      buttons.push(el('p', { class: 'hint', text: t('roadCurveHint') }));
    }
    return el('fieldset', { class: 'curve-panel' }, [
      el('legend', { text: t('roadCurves') }),
      ...buttons,
    ]);
  }

  function shapeCurvePanel(node) {
    const points = getClosedShapePoints(node);
    const curves = parseCurveEdges(node, points.length);
    const buttons = [];
    curves.forEach((curve, index) => {
      if (!curve) return;
      buttons.push(
        el('button', {
          type: 'button',
          text: t('shapeSideStraight', { n: index + 1 }),
          disabled: canWrite ? undefined : '',
          onclick: () =>
            commit(setCurveEdgeCommand(doc, node.getAttribute('id'), index, null, t('straighten'))),
        }),
      );
    });
    if (!buttons.length) {
      buttons.push(el('p', { class: 'hint', text: t('shapeCurveHint') }));
    }
    return el('fieldset', { class: 'curve-panel' }, [
      el('legend', { text: t('curvedSides') }),
      ...buttons,
    ]);
  }

  function noteEditor(node) {
    const id = node.getAttribute('id');
    if (!id) return el('div');
    const input = el('textarea', {
      rows: '4',
      maxlength: '2000',
      'aria-label': t('mapNote'),
      text: node.getAttribute('data-note') ?? '',
    });
    return el('fieldset', { class: 'map-note-editor' }, [
      el('legend', { text: t('mapNote') }),
      input,
      el('button', {
        type: 'button',
        class: 'primary',
        text: t('mapNoteSave'),
        disabled: canWrite ? undefined : '',
        onclick: () => {
          const note = input.value.trim();
          commit(setAttributesCommand(doc, id, { 'data-note': note || null }, t('mapNote')));
        },
      }),
      el('button', {
        type: 'button',
        text: t('mapNoteClear'),
        disabled: canWrite ? undefined : '',
        onclick: () => {
          input.value = '';
          commit(setAttributesCommand(doc, id, { 'data-note': null }, t('mapNote')));
        },
      }),
    ]);
  }

  function notesList() {
    const items = [];
    if (doc) {
      for (const node of walkElements(doc.documentElement)) {
        if (!supportsNotes(node)) continue;
        const note = node.getAttribute('data-note')?.trim();
        const id = node.getAttribute('id');
        if (!note || !id) continue;
        items.push(
          el('li', {}, [
            el('button', {
              type: 'button',
              class: 'note-focus-button',
              text: `${noteTargetLabel(node)} — ${note.slice(0, 80)}${note.length > 80 ? '…' : ''}`,
              title: note,
              onclick: () => focusNotedPolygon(id),
            }),
          ]),
        );
      }
    }
    return el('section', { class: 'notes-list' }, [
      el('h2', { text: t('notes') }),
      items.length ? el('ul', {}, items) : el('p', { class: 'hint', text: t('notesEmpty') }),
    ]);
  }

  function noteTargetLabel(node) {
    const name = node.getAttribute('data-name');
    if (name) return name;
    const section = node.getAttribute('data-section');
    const line = node.getAttribute('data-line');
    if (section && line) return `${section} / ${line}`;
    if (section) return section;
    return node.getAttribute('id') ?? t('mapNote');
  }

  function focusNotedPolygon(id) {
    const node = resolve(doc, id);
    if (!node || !supportsNotes(node)) return;
    const layer = nearestLayer(node);
    if (layer) state.visible[layer] = true;
    state.focusedSection = null;
    state.selection = id;
    state.vertex = null;
    state.selectedRow = ['line', 'row'].includes(node.getAttribute('data-kind')) ? id : null;
    state.graves = [];
    if (state.selectedRow) renderGraves();
    const points = getPoints(node);
    if (points.length) {
      const xs = points.map((point) => point.x);
      const ys = points.map((point) => point.y);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      const pad = Math.max(maxX - minX, maxY - minY, 10) * 0.2;
      canvas.fit({
        minX: minX - pad,
        minY: minY - pad,
        maxX: maxX + pad,
        maxY: maxY + pad,
      });
    }
    render();
    renderPanels();
  }

  function sectionLabelForm() {
    const input = el('input', {
      type: 'text',
      maxlength: '40',
      'aria-label': t('sectionLabelPrompt'),
    });
    const msg = el('p', { class: 'error' });
    const form = el(
      'form',
      {
        onsubmit: (e) => {
          e.preventDefault();
          const label = input.value.trim();
          if (!label) {
            msg.textContent = t('sectionLabelRequired');
            return;
          }
          try {
            const points = state.draft;
            const sectionCmd = createSectionCommand(doc, { label, points });
            commit(sectionCmd);
            const assignCmd = assignSectionContentsCommand(doc, label, points);
            if (assignCmd) commit(assignCmd);
            state.selection = sectionCmd.id;
            state.draft = null;
            state.draftClosed = false;
            setTool('select');
            render();
          } catch (err) {
            msg.textContent = err.message;
          }
        },
      },
      [
        el('label', {}, [t('sectionLabelPrompt'), input]),
        el('button', { type: 'submit', class: 'primary', text: t('addSection') }),
        el('button', {
          type: 'button',
          text: t('cancel'),
          onclick: () => {
            state.draft = null;
            state.draftClosed = false;
            setTool('select');
          },
        }),
        msg,
      ],
    );
    if (state.draftClosed) setTimeout(() => input.focus(), 0);
    return form;
  }

  function relabelForm(node) {
    const input = el('input', {
      type: 'text',
      value: node.getAttribute('data-section') ?? '',
      maxlength: '40',
      'aria-label': t('sectionLabelPrompt'),
    });
    return el(
      'form',
      {
        onsubmit: (e) => {
          e.preventDefault();
          const v = input.value.trim();
          if (v) commit(setAttributesCommand(doc, state.selection, { 'data-section': v }, 'Nimeä'));
        },
      },
      [
        el('label', {}, [t('sectionLabelPrompt'), input]),
        el('button', { type: 'submit', text: 'Tallenna nimi' }),
        el('button', {
          type: 'button',
          text: t('assignSectionContents'),
          onclick: () => {
            const sec = node.getAttribute('data-section')?.trim();
            const pts = node.nodeName === 'polygon' ? getPoints(node) : [];
            if (!sec || pts.length < 3) return;
            const assignCmd = assignSectionContentsCommand(doc, sec, pts);
            if (assignCmd) {
              commit(assignCmd);
              render();
              renderPanels();
            }
          },
        }),
      ],
    );
  }

  function convertForm() {
    const tol = el('input', {
      type: 'number',
      step: '0.1',
      min: '0.01',
      value: String(DEFAULT_CONVERT_TOLERANCE),
    });
    return el(
      'form',
      {
        onsubmit: (e) => {
          e.preventDefault();
          try {
            const cmd = convertPathToPolygonCommand(doc, state.selection, Number(tol.value));
            commit(cmd);
            if (cmd.approximate) showBanner(t('convertApprox'));
          } catch (err) {
            showBanner(err.message);
          }
        },
      },
      [
        el('label', {}, [t('convertTolerance'), tol]),
        el('button', { type: 'submit', text: t('convertToPolygon') }),
      ],
    );
  }

  function validationBox() {
    const { errors = [], warnings = [] } = state.validation;
    const overlapWarnings = [];
    if (doc) {
      const { sectionOverlaps, lineOverlaps } = findOverlaps(doc);
      for (const { a, b } of sectionOverlaps) {
        overlapWarnings.push({
          id: a.id || b.id,
          message: `Section "${a.label}" overlaps "${b.label}"`,
        });
      }
      for (const { a, b } of lineOverlaps) {
        overlapWarnings.push({
          id: a.id || b.id,
          message: `Row "${a.label}" overlaps "${b.label}"`,
        });
      }
    }
    const allWarnings = [...warnings, ...overlapWarnings];
    if (errors.length + allWarnings.length === 0) return el('p', { text: t('validationNone') });
    const item = (issue, kind) => {
      const ids = Array.isArray(issue.ids) ? issue.ids : issue.id ? [issue.id] : [];
      const label = `${kind === 'error' ? '⛔' : '⚠'} ${issue.message}`;
      const focus = el('button', {
        type: 'button',
        class: 'linkish',
        text: label,
        disabled: ids.length ? undefined : '',
        title: ids.length ? undefined : t('validationNoShape'),
        onclick: () => {
          // A duplicate pair shows both rows: the first is selected, the second is named.
          selectById(ids[0]);
          if (ids.length > 1) showBanner(ids.map((x) => `#${x}`).join(', '));
        },
      });
      const buttons = [focus];
      const removable = ids[0] && resolve(doc, ids[0]) && kind === 'error' && canWrite;
      if (removable && !isGroupWithShapes(resolve(doc, ids[0]))) {
        buttons.push(
          el('button', {
            type: 'button',
            class: 'danger',
            text: t('validationRemove'),
            title: t('validationRemoveHint'),
            onclick: () => {
              // Highlight first so the person sees what goes; Undo brings it back.
              selectById(ids[0]);
              const node = resolve(doc, ids[0]);
              if (!node) return;
              commit(removeElementCommand(doc, ids[0]));
              showBanner(t('validationRemoved', { id: ids[0] }));
              state.selection = null;
              render();
              renderPanels();
            },
          }),
        );
      }
      return el('li', { class: kind }, buttons);
    };
    return el('ul', { class: 'issues' }, [
      ...errors.map((i) => item(i, 'error')),
      ...allWarnings.map((i) => item(i, 'warning')),
    ]);
  }

  /** A group that still holds drawn shapes must not be removed from the check page. */
  function isGroupWithShapes(node) {
    return node?.nodeName === 'g' && [...node.childNodes].some((c) => c.nodeType === 1);
  }

  function selectById(id) {
    const node = id ? resolve(doc, id) : null;
    if (!node) return;
    const layer = nearestLayer(node);
    if (layer) state.visible[layer] = true;
    state.focusedSection = null;
    state.selection = id;
    state.vertex = null;
    state.selectedRow = ['line', 'row'].includes(node.getAttribute('data-kind')) ? id : null;
    if (state.selectedRow) renderGraves();
    else state.graves = [];
    focusPolygon(node);
    render();
    renderPanels();
  }

  function focusPolygon(node) {
    if (node?.nodeName !== 'polygon') return;
    const points = getPoints(node);
    if (!points.length) return;
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const pad = Math.max(maxX - minX, maxY - minY, 10) * 0.2;
    canvas.fit({
      minX: minX - pad,
      minY: minY - pad,
      maxX: maxX + pad,
      maxY: maxY + pad,
    });
  }

  function renderValidation() {
    renderRight();
  }

  /** The save-failed message, with the server's reason when it gave one. */
  function saveErrorText(error) {
    const reason = error?.message ? String(error.message) : '';
    return reason ? `${t('saveError')} ${reason}` : t('saveError');
  }

  function updateStatus() {
    const vp = canvas.viewport;
    const unsaved = autosave?.hasUnsaved ? t('unsaved') : '';
    const saveState = autosave
      ? ({
          clean: t('saved'),
          dirty: unsaved,
          saving: t('saving'),
          conflict: t('conflictTitle'),
          error: saveErrorText(autosave.lastError),
        }[autosave.status] ?? '')
      : '';

    let distanceInfo = '';
    if (
      (state.tool === 'road' || state.tool === 'pathway') &&
      state.draft &&
      state.draft.length > 0
    ) {
      const first = state.draft[0];
      const dist = Math.hypot(first.x - state.pointer.x, first.y - state.pointer.y);
      distanceInfo = ` · ${t('distanceToClose')}: ${dist.toFixed(1)} ${t('units')}`;
    }

    status.textContent = `x ${state.pointer.x.toFixed(2)} · y ${state.pointer.y.toFixed(2)} · ${t('zoomLabel')} ${Math.round(vp.zoom * 100)} %${distanceInfo} · ${saveState}${state.message ? ' · ' + state.message : ''}`;
    if (autosave?.status === 'conflict') showConflict();
    else if (banner.dataset.kind === 'conflict') hideBanner();
    if (autosave?.status === 'error') showSaveError();
    else if (banner.dataset.kind === 'save-error') hideBanner();
  }

  /**
   * A warning that stays until a save succeeds: the map is not on the server yet.
   * There is no close button, so it cannot be dismissed while changes are unsaved.
   */
  function showSaveError() {
    const text = saveErrorText(autosave.lastError);
    if (banner.dataset.kind === 'save-error' && banner.textContent === text) return;
    banner.hidden = false;
    banner.dataset.kind = 'save-error';
    banner.dataset.float = '';
    banner.replaceChildren(el('span', { text, role: 'alert' }));
  }

  function setStatus(text) {
    state.message = text;
    updateStatus();
  }

  /**
   * Straightened strip of a drawn row and its divider candidates. Returns { frame, cands }, or
   * { reason } with the i18n key of why the row cannot be read.
   *
   * The frame is read from the row's own four sides (rowDetectCorners), so tilted rows with extra
   * points are right; the upright bounding box is the fallback. `axis` is the row's stored
   * start-to-end direction, in the same coordinates as `points`; it picks the long side of the
   * frame (see rowFrame). A new row has no stored ends, so it passes no axis.
   */
  async function rowCandidates(points, axis = null) {
    const target = activeBgTarget();
    if (!target) return { reason: 'wandNoRow' };
    const { item } = target;
    const scale = item.scale || 1;
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const x0 = Math.min(...xs),
      x1 = Math.max(...xs);
    const y0 = Math.min(...ys),
      y1 = Math.max(...ys);
    const bgW = (x1 - x0) / scale;
    const bgH = (y1 - y0) / scale;
    if (bgW < 8 || bgH < 8) return { reason: 'rowDetectTooSmall' };
    const centre = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    const patch = await samplePatchAsync(centre, Math.max(bgW, bgH) / 2 + 40);
    if (!patch) return { reason: 'wandNoRow' };
    const toPatch = (p) => ({
      x: (p.x - item.dx) / scale - patch.originBx,
      y: (p.y - item.dy) / scale - patch.originBy,
    });
    const corners = (
      rowDetectCorners(points) ?? [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
      ]
    ).map(toPatch);
    const frame = rowFrame(corners, axis);
    if (!frame) return { reason: 'rowDetectTooSmall' };
    const straight = straightenGray(
      patch.gray,
      patch.w,
      patch.h,
      frame.start,
      frame.u,
      frame.v,
      frame.outW,
      frame.outH,
    );
    const cands = dividerCandidates(straight, frame.outW, frame.outH, {
      left: 0,
      top: 0,
      width: frame.outW,
      height: frame.outH,
    });
    return { frame, cands };
  }

  /**
   * The grave count of a drawn row, from its dividers, or null when it cannot be read. For a
   * saved row (`rowEl`) the stored ends give the axis, as in detection.
   */
  async function estimateGravesForPoints(points, rowEl = null) {
    const axis = rowEl ? storedAxis(points, rowEl) : null;
    const r = await rowCandidates(points, axis);
    if (r.reason) return null;
    return estimateGraveCount(r.cands, r.frame.outW);
  }

  /**
   * Start-to-end direction of a saved row from its own stored ends (not the points' order), in
   * the same coordinates as `points`.
   */
  function storedAxis(points, rowEl) {
    const ends = storedRowEnds(rowEl, points);
    const sStart = sideMidpoint(points, ends.start);
    const sEnd = sideMidpoint(points, ends.end);
    return { x: sEnd.x - sStart.x, y: sEnd.y - sStart.y };
  }

  /**
   * Detect the grave lines of a saved row, using the known grave count. The row is
   * straightened from its four corners, the dividers are found in that frame, and
   * each inner line is fitted to the nearest divider. The lines are stored as widths
   * relative to the drawn row, so they sit on the row the user drew. Lines with no
   * clear divider are reported as unclear; the rest is kept as found.
   */
  async function detectGravesForRow(rowId, points, count) {
    // Refuse rather than cut the number: a typo such as 2323 must not silently become 100.
    if (count > MAX_GRAVES_PER_ROW)
      return showBanner(t('rowCountTooMany', { max: MAX_GRAVES_PER_ROW }));
    const rowEl = resolve(doc, rowId);
    const axis = storedAxis(points, rowEl);
    const r = await rowCandidates(points, axis);
    if (r.reason) return showBanner(t(r.reason));
    const { frame, cands: dividers } = r;
    const fit = fitGraveRow(dividers, frame.outW, count);
    // Same unit as manual widths: the mean width is 2.1 (see DEFAULT_GRAVE_WIDTH).
    const widths = widthsFromLines(fit.lines, frame.outW, count, runsAgainstAxis(frame, axis)).map(
      (w) => w.toFixed(4),
    );
    const before = rowEl?.getAttribute('data-grave-widths') ?? null;
    commit(
      setAttributesCommand(
        doc,
        rowId,
        { 'data-grave-widths': widths.join(',') },
        t('rowDetectGraves'),
      ),
    );
    state.selection = rowId;
    const unclear = fit.unclear.length;
    showGraveDetectBanner(
      unclear
        ? t('rowDetectUncertain', { u: unclear, m: count - 1 })
        : t('rowDetectDone', { n: count }),
      rowId,
      before,
    );
    render();
  }

  /** Banner with undo: it removes the detected lines and keeps the row. */
  function showGraveDetectBanner(text, rowId, before) {
    banner.hidden = false;
    banner.dataset.kind = 'message';
    banner.dataset.float = 'true';
    banner.replaceChildren(
      el('span', { text }),
      el('button', {
        type: 'button',
        text: t('rowDetectUndo'),
        onclick: () => {
          commit(
            setAttributesCommand(doc, rowId, { 'data-grave-widths': before }, t('rowDetectGraves')),
          );
          hideBanner();
          render();
        },
      }),
      el('button', { type: 'button', text: '×', onclick: hideBanner }),
    );
  }

  function showBanner(text) {
    banner.hidden = false;
    banner.dataset.kind = 'message';
    banner.dataset.float = '';
    banner.replaceChildren(
      el('span', { text }),
      el('button', { type: 'button', text: '×', onclick: hideBanner }),
    );
  }
  function hideBanner() {
    banner.hidden = true;
    banner.replaceChildren();
    banner.dataset.kind = '';
    banner.dataset.float = '';
  }

  function showConflict() {
    if (banner.dataset.kind === 'conflict') return;
    banner.hidden = false;
    banner.dataset.kind = 'conflict';
    banner.replaceChildren(
      el('span', { text: t('conflictTitle') + ' ' }),
      el('button', { type: 'button', text: t('conflictReload'), onclick: reloadFromServer }),
      el('button', { type: 'button', text: t('conflictKeep'), onclick: keepMine }),
    );
  }

  async function reloadFromServer() {
    const data = await api(`${base}map/working`, { signal: ctx.signal });
    doc = parse(data.svg);
    ensureAllLayers(doc);
    state.workingBaseSvg = data.svg;
    history.clear();
    autosave.acceptServerVersion(data.lock_version);
    state.validation = data.validation ?? state.validation;
    hideBanner();
    render();
    renderPanels();
  }

  async function keepMine() {
    if (!confirm(t('conflictKeepConfirm'))) return;
    const data = await api(`${base}map/working`, { signal: ctx.signal });
    // Only this editor's version of the conflicting elements is kept. The other
    // editor's rows and the rest of the others' changes are merged in, so the save
    // does not delete them.
    const merged = keepMineMerge({
      baseSvg: state.workingBaseSvg ?? data.svg,
      localSvg: serialize(doc),
      serverSvg: data.svg,
    });
    if (merged.conflicts.length > 0) {
      showConflict();
      return;
    }
    doc = parse(merged.svg);
    history.clear();
    ensureAllLayers(doc);
    state.workingBaseSvg = data.svg;
    state.validation = data.validation ?? state.validation;
    hideBanner();
    render();
    renderPanels();
    await autosave.keepMine(data.lock_version);
  }

  function updateMultiUserWarning() {
    if (!state.lastEditedBy || !ctx.user?.sub) {
      multiUserWarning.hidden = true;
      return;
    }

    // Only show warning if another user (not the current user) made the last edit
    if (state.lastEditedBy !== ctx.user.sub) {
      const timeAgo = formatTimeAgo(state.lastEditedAt);
      const displayName = state.lastEditedName || 'Another user';
      multiUserWarning.hidden = false;
      multiUserWarning.replaceChildren(
        createUserProfile({
          name: displayName,
          pictureUrl: state.lastEditedPictureUrl,
          size: 22,
        }),
        el('span', {
          text: `⚠️ ${displayName} edited this map ${timeAgo}. Changes may conflict.`,
        }),
        el('button', {
          type: 'button',
          text: 'Reload',
          onclick: reloadFromServer,
        }),
      );
    } else {
      multiUserWarning.hidden = true;
    }
  }

  function formatTimeAgo(date) {
    if (!date) return 'recently';
    const seconds = Math.floor((new Date() - date) / 1000);
    if (seconds < 60) return 'just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  }

  let syncInProgress = false;
  let syncPending = false;

  async function syncFromServer(expectedLock = null) {
    if (syncInProgress) {
      syncPending = true;
      return;
    }
    syncInProgress = true;
    try {
      const data = await api(`${base}map/working`, { signal: ctx.signal });
      const decision = serverMapDecision({
        serverLock: data.lock_version,
        localLock: autosave?.lockVersion ?? 0,
        expectedLock,
        saveInFlight,
        gestureActive: Boolean(state.drag),
      });
      if (decision === 'ignore' || decision === 'wait-gesture') return;
      if (decision === 'wait-save') {
        // The sync runs after the save; the periodic check also asks again.
        syncAfterSave = true;
        return;
      }

      const acknowledgedSvg = state.workingBaseSvg ?? serialize(doc);
      const result = mergeOthersInPlace(acknowledgedSvg, data.svg);
      if (result.status === 'conflict') {
        showConflict();
        collaborativeIndicator.setSyncStatus('Conflict');
        return;
      }
      state.workingBaseSvg = data.svg;
      state.validation = data.validation ?? { errors: [], warnings: [] };
      ensureAllLayers(doc);
      if (autosave?.hasUnsaved) {
        autosave.acceptServerVersion(data.lock_version, true);
      } else {
        autosave.acceptServerVersion(data.lock_version);
      }
      render();
      renderPanels();
      noticeMovedRows(result.rowMoves, result.movedIds);
      // Highlight the drawn element, not the document node: only the canvas copy has
      // the dataset and styles that the highlight uses.
      for (const id of result.remoteIds) {
        const element = document.querySelector(`svg.canvas [id="${CSS.escape(id)}"]`);
        highlightUserElement(element, data.updated_by);
      }
    } catch (err) {
      if (!(err instanceof ApiError)) console.error('Live map sync failed:', err);
      collaborativeIndicator.setSyncStatus('Offline');
    } finally {
      syncInProgress = false;
      if (syncPending) {
        syncPending = false;
        void syncFromServer();
      }
    }
  }

  // Multi-user editing check: periodically poll for newer edits by other users
  let multiUserCheckInterval = null;
  const onMapChanged = (event) => {
    const detail = event.detail;
    if (!detail) return;
    const newTime = detail.updated_at ? new Date(detail.updated_at) : null;
    if (!newTime) return;
    if (!state.lastEditedAt || newTime > state.lastEditedAt) {
      state.lastEditedBy = detail.updated_by ?? null;
      state.lastEditedName = detail.updated_by_name ?? null;
      state.lastEditedPictureUrl = detail.updated_by_picture_url ?? null;
      state.lastEditedAt = newTime;
      updateMultiUserWarning();
    }
    if (detail.updated_by !== ctx.user?.sub) {
      void syncFromServer(detail.lock_version);
    }
  };

  function startMultiUserCheck() {
    window.addEventListener('sigma:map-changed', onMapChanged);
    multiUserCheckInterval = setInterval(async () => {
      try {
        const data = await api(`${base}map/working`, { signal: ctx.signal });
        if (data.updated_at) {
          const newTime = new Date(data.updated_at);
          if (!state.lastEditedAt || newTime > state.lastEditedAt) {
            state.lastEditedBy = data.updated_by ?? null;
            state.lastEditedName = data.updated_by_name ?? null;
            state.lastEditedAt = newTime;
            updateMultiUserWarning();
          }
          void syncFromServer(data.lock_version);
        }
      } catch {
        // silent fail on polling error; will retry on next interval
      }
    }, 5000); // Check every 5 seconds
  }

  function stopMultiUserCheck() {
    window.removeEventListener('sigma:map-changed', onMapChanged);
    if (multiUserCheckInterval) {
      clearInterval(multiUserCheckInterval);
      multiUserCheckInterval = null;
    }
  }

  // Start multi-user check when editor loads
  startMultiUserCheck();

  function assetUrl(id) {
    return new URL(`../api/admin/${base}assets/${id}`, location.href).href;
  }

  async function loadBackgroundImage() {
    const items = listBackgroundItems(doc);
    await Promise.all(
      items.map(async (item) => {
        if (item.tileset && !state.bgTilesets.has(item.tileset)) {
          try {
            const { tileset } = await api(`${base}tilesets/${item.tileset}`, {
              signal: ctx.signal,
            });
            state.bgTilesets.set(tileset.id, {
              id: tileset.id,
              name: tileset.name,
              w: tileset.width,
              h: tileset.height,
              tiles: tileset.manifest?.tiles ?? [],
            });
          } catch {
            // keep unloaded tileset non-fatal
          }
        } else if (item.asset && !state.bgAssets.has(item.asset)) {
          await new Promise((done) => {
            const img = new Image();
            img.onload = () => {
              state.bgAssets.set(item.asset, { w: img.naturalWidth, h: img.naturalHeight });
              done();
            };
            img.onerror = () => done();
            img.src = assetUrl(item.asset);
          });
        }
      }),
    );
  }

  async function onBackgroundPicked(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const hadBackgrounds = listBackgroundItems(doc).length > 0;
    const isSigma =
      file.name.toLowerCase().endsWith('.sigma') ||
      file.type === 'application/zip' ||
      file.type === 'application/x-zip-compressed';
    const form = new FormData();
    form.append('file', file);
    try {
      if (isSigma) {
        const { tileset } = await api(`${base}tilesets`, {
          method: 'POST',
          form,
          signal: ctx.signal,
        });
        state.bgTilesets.set(tileset.id, {
          id: tileset.id,
          name: tileset.name,
          w: tileset.width,
          h: tileset.height,
          tiles: tileset.manifest?.tiles ?? [],
        });
        state.visible.background = true;
        const cmd = addBackgroundItemCommand(doc, {
          'data-tileset': tileset.id,
          'data-name': tileset.name,
          'data-dx': '0',
          'data-dy': '0',
          'data-scale': '1',
          'data-opacity': '0.6',
          'data-visible-default': 'true',
        });
        state.activeBg = cmd.itemId;
        commit(cmd);
        if (!hadBackgrounds) {
          canvas.fit({ minX: 0, minY: 0, maxX: tileset.width, maxY: tileset.height });
        }
      } else {
        form.append('kind', 'background');
        const { asset } = await api(`${base}assets`, {
          method: 'POST',
          form,
          signal: ctx.signal,
        });
        state.bgAssets.set(asset.id, { w: asset.width, h: asset.height });
        state.visible.background = true;
        const label = file.name.replace(/\.[^.]+$/, '').slice(0, 80) || 'Background';
        const cmd = addBackgroundItemCommand(doc, {
          'data-asset': asset.id,
          'data-name': label,
          'data-dx': '0',
          'data-dy': '0',
          'data-scale': '1',
          'data-opacity': '0.6',
          'data-visible-default': 'true',
        });
        state.activeBg = cmd.itemId;
        commit(cmd);
        if (!hadBackgrounds) {
          canvas.fit({ minX: 0, minY: 0, maxX: asset.width, maxY: asset.height });
        }
      }
      render();
      renderPanels();
    } catch (err) {
      showBanner(err.message);
    } finally {
      e.target.value = '';
    }
  }

  function legacyCopyText(text) {
    const previousFocus = document.activeElement;
    const field = Object.assign(document.createElement('textarea'), { value: text });
    field.setAttribute('readonly', '');
    field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
    document.body.append(field);
    field.select();
    try {
      return document.execCommand('copy');
    } finally {
      field.remove();
      previousFocus?.focus?.({ preventScroll: true });
    }
  }

  function openSigmaInfoDialog() {
    const specText = [
      '.sigma tileset specification (renamed .zip archive)',
      '====================================================',
      '1. Archive structure:',
      '   - manifest.json (at archive root)',
      '   - tiles/<row>_<col>.webp (or .png / .jpg; any relative path without "..")',
      '',
      '2. manifest.json schema:',
      '{',
      '  "format": "sigma-tileset",',
      '  "version": 1,',
      '  "name": "My Graveyard Map",',
      '  "width": 11950,',
      '  "height": 8944,',
      '  "tileWidth": 2048,',
      '  "tileHeight": 2048,',
      '  "tiles": [',
      '    { "x": 0, "y": 0, "width": 2048, "height": 2048, "file": "tiles/0_0.webp" }',
      '  ]',
      '}',
      '',
      '3. Limits:',
      '   - Max archive size: 100 MB; max tiles: 500; max single tile: 25 MB.',
      '   - Tile images must be PNG, JPEG, or WebP (checked by magic bytes).',
      '',
      '4. Example Python script (using ffmpeg + zipfile):',
      'python -c "',
      'import json, os, subprocess, tempfile, zipfile',
      'src, dst = \\"large_map.png\\", \\"large_map.sigma\\"',
      'W, H, TW, TH = 11950, 8944, 2048, 2048',
      'tiles = []',
      'with tempfile.TemporaryDirectory() as tmp:',
      '    os.makedirs(os.path.join(tmp, \\"tiles\\"), exist_ok=True)',
      '    for y in range(0, H, TH):',
      '        for x in range(0, W, TW):',
      '            w, h = min(TW, W - x), min(TH, H - y)',
      '            rel = f\\"tiles/{y//TH}_{x//TW}.webp\\"',
      '            subprocess.run([\\"ffmpeg\\", \\"-v\\", \\"error\\", \\"-y\\", \\"-i\\", src,',
      '                \\"-vf\\", f\\"crop={w}:{h}:{x}:{y}\\", \\"-c:v\\", \\"libwebp\\", \\"-lossless\\", \\"1\\",',
      '                os.path.join(tmp, rel)], check=True)',
      '            tiles.append({\\"x\\": x, \\"y\\": y, \\"width\\": w, \\"height\\": h, \\"file\\": rel})',
      '    m = {\\"format\\": \\"sigma-tileset\\", \\"version\\": 1, \\"width\\": W, \\"height\\": H, \\"tileWidth\\": TW, \\"tileHeight\\": TH, \\"tiles\\": tiles}',
      '    with zipfile.ZipFile(dst, \\"w\\", zipfile.ZIP_STORED) as zf:',
      '        zf.writestr(\\"manifest.json\\", json.dumps(m, indent=2))',
      '        for t in tiles: zf.write(os.path.join(tmp, t[\\"file\\"]), t[\\"file\\"])',
      '"',
    ].join('\n');

    const snippet = el('code', { id: 'sigma-spec-snippet', text: specText });
    const statusTip = el('span', { class: 'copy-tip', role: 'status' });
    let copyTimer = null;
    const copyBtn = el('button', {
      type: 'button',
      class: 'copy-button',
      text: t('copyForAgent'),
      onclick: async () => {
        clearTimeout(copyTimer);
        let ok = false;
        try {
          await navigator.clipboard.writeText(specText);
          ok = true;
        } catch {
          ok = legacyCopyText(specText);
        }
        statusTip.textContent = ok ? t('copied') : t('copyFailed');
        copyTimer = setTimeout(() => {
          statusTip.textContent = '';
        }, 2000);
      },
    });

    const dialog = el(
      'dialog',
      {
        class: 'sigma-info-dialog',
        closedby: 'any',
        'aria-labelledby': 'sigma-info-title',
      },
      [
        el('h1', { id: 'sigma-info-title', text: t('sigmaInfoTitle') }),
        el('p', { text: t('sigmaInfoIntro') }),
        el('div', { class: 'sigma-spec-actions' }, [copyBtn, statusTip]),
        el('pre', { class: 'sigma-spec-pre' }, [snippet]),
        el('menu', { class: 'dialog-actions' }, [
          el('button', {
            type: 'button',
            text: t('close'),
            autofocus: '',
            onclick: () => dialog.close(),
          }),
        ]),
      ],
    );

    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const outside = (ev) => {
        const r = dialog.getBoundingClientRect();
        return (
          ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom
        );
      };
      dialog.addEventListener('pointerdown', (ev) => {
        pressedOutside = outside(ev);
      });
      dialog.addEventListener('pointerup', (ev) => {
        if (pressedOutside && outside(ev)) dialog.close();
      });
    }

    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
  }

  // Working copy preview (staging verification without publishing).

  async function openPreview() {
    if (!doc) return;
    try {
      await autosave?.flushNow();
    } catch {
      // show current in-memory preview even if flush fails
    }
    const pubDoc = publicView(doc);
    const previewGraves = pubDoc.createElementNS('http://www.w3.org/2000/svg', 'g');
    previewGraves.setAttribute('id', 'preview-graves');
    previewGraves.setAttribute('data-layer', 'preview-graves');
    for (const row of walkElements(pubDoc.documentElement)) {
      if (row.getAttribute('data-kind') !== 'line') continue;
      const count = Number(row.getAttribute('data-grave-count') || 0);
      if (count < 1) continue;
      const graves = generateGravesForRow(row, count, loadGraveWidthsFromRow(row, count));
      for (const grave of graves) {
        const polygon = pubDoc.createElementNS('http://www.w3.org/2000/svg', 'polygon');
        polygon.setAttribute('points', formatPoints(grave.points));
        polygon.setAttribute('class', 'preview-grave-polygon');
        polygon.setAttribute('data-preview-category', 'graveLines');
        previewGraves.appendChild(polygon);
      }
    }
    pubDoc.documentElement.appendChild(previewGraves);
    const previewCategories = collectPreviewCategories(pubDoc);
    const previewState = createPreviewState(previewCategories);
    const stageHost = el('div', { class: 'stage', style: 'width:76vw;height:68vh;' });
    const previewCanvas = createCanvas(stageHost);
    const parsed = parseForCanvas(serialize(pubDoc));
    for (const layer of parsed.childNodes) {
      if (layer.nodeType !== 1 || !layer.getAttribute('data-layer')) continue;
      if (layer.getAttribute('data-layer') === 'background') {
        for (const item of listBackgroundItems(doc)) {
          if (!item.visible) continue;
          const dims = bgDimensions(item);
          if (!dims) continue;
          if (dims.tiles) {
            const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
            g.setAttribute('transform', `translate(${item.dx} ${item.dy}) scale(${item.scale})`);
            g.setAttribute('opacity', String(item.opacity));
            for (const tile of dims.tiles) {
              const img = document.createElementNS('http://www.w3.org/2000/svg', 'image');
              img.setAttribute('href', assetUrl(tile.asset));
              img.setAttribute('x', String(tile.x));
              img.setAttribute('y', String(tile.y));
              img.setAttribute('width', String(tile.width));
              img.setAttribute('height', String(tile.height));
              img.setAttribute('preserveAspectRatio', 'none');
              g.append(img);
            }
            previewCanvas.background.append(g);
          } else if (item.asset) {
            const img = document.createElementNS('http://www.w3.org/2000/svg', 'image');
            img.setAttribute('href', assetUrl(item.asset));
            img.setAttribute('x', String(item.dx));
            img.setAttribute('y', String(item.dy));
            img.setAttribute('width', String(dims.w * item.scale));
            img.setAttribute('height', String(dims.h * item.scale));
            img.setAttribute('opacity', String(item.opacity));
            previewCanvas.background.append(img);
          }
        }
        continue;
      }
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('data-layer', layer.getAttribute('data-layer'));
      for (const child of [...layer.childNodes]) {
        if (child.nodeType === 1) g.append(document.importNode(child, true));
      }
      previewCanvas.layers.append(g);
    }
    // Simple map: grave rows and grave lines hidden, section numbers shown inside each section.
    const sectionNumbers = document.importNode(buildSectionNumberGroup(pubDoc), true);
    sectionNumbers.style.display = 'none';
    previewCanvas.layers.append(sectionNumbers);
    const mapMode = el('select', { 'aria-label': t('previewMapMode') }, [
      el('option', { value: 'full', text: t('previewMapFull') }),
      el('option', { value: 'simple', text: t('previewMapSimple') }),
    ]);
    const visibilityChecks = {};
    const applyMapMode = () => {
      const simple = mapMode.value === 'simple';
      if (previewState.graveLines) {
        previewState.graveLines.visible = !simple;
        if (visibilityChecks.graveLines) visibilityChecks.graveLines.checked = !simple;
      }
      sectionNumbers.style.display = simple ? 'inline' : 'none';
      applyPresentation();
    };
    mapMode.addEventListener('change', applyMapMode);
    const lineOptions = ['solid', 'dashed', 'dotted'].map((value) =>
      el('option', { value, text: t(`lineStyle.${value}`) }),
    );
    const sectionStyle = el('select', { 'aria-label': t('previewSectionLines') }, lineOptions);
    const graveStyle = el(
      'select',
      { 'aria-label': t('previewGraveLines') },
      lineOptions.map((option) => option.cloneNode(true)),
    );
    const applyPresentation = () => {
      applyPreviewPresentation(previewCanvas.world, previewState);
      applyPreviewLineStyles(previewCanvas.world, sectionStyle.value, graveStyle.value);
    };
    sectionStyle.addEventListener('change', applyPresentation);
    graveStyle.addEventListener('change', applyPresentation);

    const categoryLabels = {
      sections: t('previewSections'),
      buildings: t('kindBuilding'),
      roads: t('previewRoads'),
      graveLines: t('previewGraves'),
      'feature:area': t('kindArea'),
      'feature:note': t('kindNote'),
      'feature:tree': t('kindTree'),
      'feature:statue': t('kindStatue'),
      'feature:waterSource': t('kindWaterSource'),
      'feature:trashCan': t('kindTrashCan'),
      'feature:infoScreen': t('kindInfoScreen'),
      'feature:area:parkingLot': t('areaKind.parkingLot'),
      'feature:area:gravel': t('areaKind.gravel'),
      'feature:area:rock': t('areaKind.rock'),
      'feature:area:asphalt': t('areaKind.asphalt'),
      'feature:area:grass': t('areaKind.grass'),
      'feature:area:bush': t('areaKind.bush'),
      'feature:area:wall': t('areaKind.wall'),
      'feature:path': t('kindArea'),
    };
    const colorControls = previewCategories.map((category) => {
      const state = previewState[category];
      const label = categoryLabels[category] ?? category.slice(8);
      const color = el('input', {
        type: 'color',
        value: state.color,
        'aria-label': `${label}: ${t('previewColor')}`,
        oninput: () => {
          state.color = color.value;
          applyPresentation();
        },
      });
      const fill = el('input', {
        type: 'color',
        value: state.fill,
        'aria-label': `${label}: ${t('previewFill')}`,
        oninput: () => {
          state.fill = fill.value;
          applyPresentation();
        },
      });
      const texture = el(
        'select',
        { 'aria-label': `${label}: ${t('previewTexture')}` },
        PREVIEW_TEXTURES.map((value) =>
          el('option', {
            value,
            text: t(`texture.${value}`),
            selected: state.texture === value ? '' : undefined,
          }),
        ),
      );
      texture.addEventListener('change', () => {
        state.texture = texture.value;
        applyPresentation();
      });
      const opacityValue = el('output', { text: `${Math.round(state.opacity * 100)}%` });
      const opacity = el('input', {
        type: 'range',
        min: '0',
        max: '1',
        step: '0.05',
        value: String(state.opacity),
        'aria-label': `${label}: ${t('previewOpacity')}`,
        oninput: () => {
          state.opacity = Number(opacity.value);
          opacityValue.textContent = `${Math.round(state.opacity * 100)}%`;
          applyPresentation();
        },
      });
      return el('label', { class: 'preview-color-control' }, [
        el('strong', { text: label }),
        el('span', {}, [t('previewColor'), color]),
        el('span', {}, [t('previewFill'), fill]),
        el('span', {}, [t('previewTexture'), texture]),
        el('span', {}, [t('previewOpacity'), opacity, opacityValue]),
      ]);
    });
    const visibility = previewCategories.map((category) => {
      const checkbox = el('input', {
        type: 'checkbox',
        checked: '',
        onchange: () => {
          previewState[category].visible = checkbox.checked;
          applyPresentation();
        },
      });
      visibilityChecks[category] = checkbox;
      return el('label', {}, [checkbox, categoryLabels[category] ?? category.slice(8)]);
    });
    const visibilityBox = el('details', { class: 'preview-visibility-box' }, [
      el('summary', { text: t('previewVisibility') }),
      ...visibility,
    ]);

    const savePreviewSvg = () => {
      const output = parse(serialize(pubDoc));
      applyPreviewPresentation(output.documentElement, previewState);
      applyPreviewLineStyles(output.documentElement, sectionStyle.value, graveStyle.value);
      if (mapMode.value === 'simple') {
        output.documentElement.appendChild(
          output.importNode(buildSectionNumberGroup(output), true),
        );
      }
      const blob = new Blob([serialize(output)], { type: 'image/svg+xml' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'graveyard-map-preview.svg';
      link.click();
      URL.revokeObjectURL(link.href);
    };

    const vb = (doc.documentElement.getAttribute('viewBox') ?? '0 0 1000 1000')
      .split(/\s+/)
      .map(Number);
    const dialog = el('dialog', {}, [
      el('h2', { text: t('previewTitle') }),
      el('div', { class: 'preview-line-controls' }, [
        el('label', {}, [t('previewMapMode'), mapMode]),
        el('label', {}, [t('previewSectionLines'), sectionStyle]),
        el('label', {}, [t('previewGraveLines'), graveStyle]),
      ]),
      el('div', { class: 'preview-color-controls' }, colorControls),
      visibilityBox,
      stageHost,
      el('menu', { class: 'dialog-actions' }, [
        el('button', { type: 'button', text: t('previewSaveSvg'), onclick: savePreviewSvg }),
        el('button', { type: 'button', text: t('back'), onclick: () => dialog.close() }),
      ]),
    ]);
    root.append(dialog);
    dialog.addEventListener('close', () => {
      previewCanvas.destroy();
      dialog.remove();
    });
    dialog.showModal();
    applyPresentation();
    previewCanvas.fit({ minX: vb[0], minY: vb[1], maxX: vb[0] + vb[2], maxY: vb[1] + vb[3] });
  }

  // Draft save dialog.

  async function openSaveDraft() {
    const note = el('textarea', { rows: '3', maxlength: '500', 'aria-label': t('draftNote') });
    const statusBox = el('div', { class: 'status-message' });
    const dialog = el('dialog', {}, [
      el('h2', { text: t('draftTitle') }),
      el('label', {}, [t('draftNote'), note]),
      statusBox,
      el('menu', { class: 'dialog-actions' }, [
        el('button', { type: 'button', text: t('cancel'), onclick: () => dialog.close() }),
        el('button', {
          type: 'button',
          class: 'primary',
          text: t('draftSave'),
          onclick: async () => {
            statusBox.textContent = '';
            try {
              await autosave.flushNow();
              if (autosave.status === 'conflict') throw new Error(t('conflictTitle'));
              const res = await saveDraftSnapshot(note.value);
              dialog.close();
              showBanner(`${t('draftSaved')} #${res.draft_no}`);
            } catch (err) {
              const requestId = err?.data?.request_id;
              const issueText = apiIssueText(err);
              statusBox.textContent = [
                err?.message || t('error'),
                issueText,
                requestId ? `${t('requestId')}: ${requestId}` : '',
              ]
                .filter(Boolean)
                .join('\n');
              statusBox.className = 'status-message error';
            }
          },
        }),
      ]),
    ]);
    root.append(dialog);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.showModal();
  }

  // Publish dialog.

  async function openPublish() {
    const note = el('textarea', { rows: '3', maxlength: '500', 'aria-label': t('publishNote') });
    const errorsBox = el('ul', { class: 'issues' });
    const dialog = el('dialog', {}, [
      el('h2', { text: t('publishTitle') }),
      el('label', {}, [t('publishNote'), note]),
      errorsBox,
      el('menu', { class: 'dialog-actions' }, [
        el('button', { type: 'button', text: t('cancel'), onclick: () => dialog.close() }),
        el('button', {
          type: 'button',
          class: 'primary',
          text: t('publishConfirm'),
          onclick: async () => {
            errorsBox.replaceChildren();
            try {
              await autosave.flushNow();
              if (autosave.status === 'conflict') throw new Error(t('conflictTitle'));
              const res = await api(`${base}map/publish`, {
                method: 'POST',
                body: { note: note.value },
                signal: ctx.signal,
              });
              dialog.close();
              showBanner(`${t('publishDone')} v${res.version.version_no}`);
            } catch (err) {
              if (err instanceof ApiError && err.status === 422) {
                const errs = err.details?.errors ?? [];
                errorsBox.append(
                  el('li', { text: t('publishBlocked') }),
                  ...errs.map((i) => el('li', { class: 'error', text: i.message })),
                );
              } else {
                const issueText = apiIssueText(err);
                errorsBox.append(
                  el('li', { class: 'error', text: err.message }),
                  ...(issueText
                    ? issueText.split('\n').map((text) => el('li', { class: 'error', text }))
                    : []),
                );
              }
            }
          },
        }),
      ]),
    ]);
    root.append(dialog);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.showModal();
  }

  function renderGraves() {
    if (!state.selectedRow) {
      state.graves = [];
      scheduleOverlayRender();
      return;
    }

    const rowEl = resolve(doc, state.selectedRow);
    if (!rowEl) {
      state.graves = [];
      scheduleOverlayRender();
      return;
    }

    const graveCount = parseInt(rowEl.getAttribute('data-grave-count') || 0, 10);
    if (graveCount <= 0) {
      state.graves = [];
      scheduleOverlayRender();
      return;
    }

    const widths = loadGraveWidthsFromRow(rowEl, graveCount);
    const graves = generateGravesForRow(rowEl, graveCount, widths);
    state.graves = graves || [];
    scheduleOverlayRender();
  }

  // Wire up.
  const keydown = (e) => onKey(e);
  const keyup = (e) => onKeyUp(e);
  window.addEventListener('keydown', keydown, { signal: ctx.signal });
  window.addEventListener('keyup', keyup, { signal: ctx.signal });
  // Back online: send the changes that failed to save while the connection was down.
  window.addEventListener(
    'online',
    () => {
      if (autosave?.hasUnsaved) void autosave.flushNow();
    },
    { signal: ctx.signal },
  );
  // Closing or reloading the tab with changes the server has not got yet.
  window.addEventListener(
    'beforeunload',
    (e) => {
      if (!autosave?.hasUnsaved) return;
      e.preventDefault();
      e.returnValue = '';
    },
    { signal: ctx.signal },
  );

  // Initial panels before data arrives.
  renderToolbar();
  setStatus(t('loading'));
  void aiMapping.refresh();

  return () => {
    // Leaving the editor (for example by navigating within the app) must not
    // drop the last changes that were still waiting for the debounce timer.
    autosave?.flushNow().catch(() => {});
    autosave?.dispose();
    aiMapping.destroy();
    collaborativeIndicator.dispose();
    drawers.dispose();
    canvas.destroy();
    stopMultiUserCheck();
    root.remove();
  };
}

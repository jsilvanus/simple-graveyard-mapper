/**
 * AI row suggestions in the editor: the toolbar button, the panel (area, estimate, run and the
 * review list) and the dashed overlay. The server reads the map image; this module makes each
 * rectangle exact in the browser, counts the graves with the existing divider detection and
 * keeps every suggestion out of the SVG document until someone accepts it.
 */

import { bgRectOf } from '../../shared/aiRect.js';
import { api, apiBlob, ApiError } from '../api.js';
import { t, formatDateTime } from '../../shared/i18n/index.js';
import { walkElements } from '../../../shared/svg/xml.js';
import { pointInPolygon } from '../../../shared/svg/geometry.js';
import { findRowCorners } from '../core/cornerFinder.js';
import { knownRowsIn } from '../core/aiKnownRows.js';
import { agentPanelNodes, copyText, h } from './aiAgentView.js';
import { openCropView } from './aiCropView.js';
import { bgToMap, graveLinesOf, mapToBg } from './cornerSpace.js';
import { getPoints } from '../core/editOps.js';
import { sectionAt } from '../core/lineOps.js';
import {
  cornerNoteKey,
  createSuggestedRowsCommand,
  markDuplicates,
  overlapsExistingRow,
  pointsOf,
  alongPairOf,
  boundsOf,
} from '../core/aiSuggestions.js';
import {
  beginDrag,
  canAccept,
  createItemActions,
  discardItem,
  newItemState,
} from '../core/aiItemState.js';

const POLL_MS = 2000;
const POLL_MAX_MS = 10000;
/** An agent run is polled this often, and more slowly after AGENT_SLOW_AFTER_MS. */
const AGENT_POLL_MS = 5000;
const AGENT_SLOW_MS = 15000;
const AGENT_SLOW_AFTER_MS = 10 * 60 * 1000;
/** Longest half-side of a corner-finder patch, in background pixels. Longer rows fall back to the rough box. */
const MAX_PATCH_HALF_BG_PX = 900;
/** The server's minimum side for an area, in background pixels. */
const MIN_AREA_BG_PX = 100;
const DRAG_SLOP_MOUSE = 6;
const DRAG_SLOP_TOUCH = 12;
const SVG_NS = 'http://www.w3.org/2000/svg';
/** Error codes a finished run can carry. Anything else is read as `unavailable`. */
const RUN_ERROR_CODES = [
  'auth',
  'rate_limited',
  'rejected',
  'unavailable',
  'interrupted',
  'render',
  'refusal',
  'truncated',
  'bad_output',
  'write',
  'internal',
  'agent_expired',
  'background_missing',
];

const bounds = (points) => ({
  x0: Math.min(...points.map((p) => p.x)),
  y0: Math.min(...points.map((p) => p.y)),
  x1: Math.max(...points.map((p) => p.x)),
  y1: Math.max(...points.map((p) => p.y)),
});

/** The background item as the server knows it: a tileset or an asset. */
function sourceOf(item) {
  return item.tileset ? { kind: 'tileset', id: item.tileset } : { kind: 'asset', id: item.asset };
}

/** Whether a finished or running run was made from this background item. */
function sourceMatches(run, item) {
  const src = run?.source;
  if (!src || !item) return false;
  const want = sourceOf(item);
  return src.kind === want.kind && String(src.id) === String(want.id);
}

/** Position of a background item on the map: the part that changes what the corners mean. */
function geoOf(item) {
  return { dx: item.dx ?? 0, dy: item.dy ?? 0, scale: item.scale || 1 };
}

function sameGeo(a, b) {
  return a.dx === b.dx && a.dy === b.dy && a.scale === b.scale;
}

/**
 * The AI mapping controller for one open editor.
 *
 * @param {{
 *   base: string,
 *   canWrite: boolean,
 *   stage: HTMLElement,
 *   signal: AbortSignal,
 *   doc: () => any,
 *   tool: () => string,
 *   setTool: (tool: string) => void,
 *   activeTarget: () => ({ item: any, dims: { w: number, h: number } } | null),
 *   samplePatchAsync: (v: {x:number,y:number}, halfBgPx: number) => Promise<any>,
 *   rowCandidates: (points: {x:number,y:number}[], axis?: {x:number,y:number}) => Promise<any>,
 *   commit: (command: any) => void,
 *   requestRender: () => void,
 *   zoom: () => number,
 *   fitBox?: (box: { minX: number, minY: number, maxX: number, maxY: number }, avoidRect?: DOMRect | null) => void,
 * }} deps
 */
export function createAiMapping(deps) {
  const mapBase = deps.base;
  const storageKey = `sigma-ai-run:${mapBase}`;
  const apiBase = `${mapBase}ai-mapping`;

  const button = h('button', {
    type: 'button',
    class: 'ai-tool-button',
    'data-tool': 'ai-mapping',
    text: t('aiMapButton'),
    hidden: true,
    on: { click: () => openPanel() },
  });
  const panel = h('section', {
    class: 'ai-panel',
    'aria-label': t('aiPanelLabel'),
    hidden: true,
  });
  deps.stage.append(panel);

  let available = false;
  let enabled = false;
  let open = false;
  /** 'area' | 'estimate' | 'running' | 'processing' | 'results' */
  let view = 'area';
  let section = null;
  /** The chosen area in map coordinates. */
  let area = null;
  let estimate = null;
  /** The run this tab is following: the server's run object, with its `source`. */
  let run = null;
  /** The open zoomed review, if any. */
  let zoom = null;
  /** A run another person started on this map. Shown only when the panel is opened. */
  let otherRunId = null;
  let items = [];
  let selectedId = null;
  let message = '';
  let pollTimer = null;
  let pollDelay = POLL_MS;
  let destroyed = false;
  let areaGesture = null;
  let handleDrag = null;
  let onMapCount = 0;
  /** Probable unique rows among the results: groups of likely duplicates. */
  let uniqueRows = 0;
  /** Suggestions accepted in this review, kept for the duplicate marks of the ones left. */
  let acceptedItems = [];
  /** The corners each accepted suggestion became, by item. */
  const acceptedOwn = new Map();
  let processing = { done: 0, total: 0 };
  /** The agent text and its expiry: in memory only, never in storage. */
  let agentText = null;
  let agentExpires = null;
  /** True while a request for an agent text is out: its buttons are disabled, so no double run. */
  let busy = false;
  /** Ended runs of this graveyard with suggestions, from the last GET. */
  let recentRuns = [];

  const bgTarget = () => deps.activeTarget();
  /** Per-item measuring, drag and recount rules (aiItemState.js). */
  const actions = createItemActions({
    rowCandidates: deps.rowCandidates,
    isLabelTaken: (it) => labelTaken(it),
  });
  const { recount, measure, endDrag, cancelDrag, remeasure } = actions;

  /** Map rectangle -> background pixels of the active item, whole pixels inside the image. */
  function bgRect(rect, target) {
    return bgRectOf(rect, target.item, target.dims);
  }

  function sectionList() {
    const doc = deps.doc();
    if (!doc) return [];
    const out = [];
    for (const node of walkElements(doc.documentElement)) {
      if (node.getAttribute('data-kind') !== 'section') continue;
      const label = node.getAttribute('data-section');
      const points = getPoints(node);
      if (!label || points.length < 3) continue;
      out.push({ label, points });
    }
    return out;
  }

  function stopPolling() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  }

  function schedulePoll(delay = pollDelay) {
    stopPolling();
    if (destroyed) return;
    // An agent run is not polled while the tab is hidden; visibilitychange picks it up again.
    if (run?.executor === 'agent' && document.hidden) return;
    pollTimer = setTimeout(() => void pollRun(), delay);
  }

  /** The delay before the next poll of the run that is followed. */
  function nextDelay() {
    if (run?.executor !== 'agent') return pollDelay;
    const started = Date.parse(run.created_at);
    return Date.now() - started > AGENT_SLOW_AFTER_MS ? AGENT_SLOW_MS : AGENT_POLL_MS;
  }

  function onVisibilityChange() {
    if (!document.hidden && run?.status === 'running' && run.executor === 'agent') {
      schedulePoll(0);
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange);

  /**
   * Remembers the run of this tab, with the section it was made for, so a reload or "Lataa
   * edellinen ehdotus" finds both again.
   */
  function rememberRun(id, sectionLabel = null) {
    try {
      if (id) sessionStorage.setItem(storageKey, JSON.stringify({ id, section: sectionLabel }));
      else sessionStorage.removeItem(storageKey);
    } catch {
      // Private mode or storage off: the run can still be found through active_run_id.
    }
  }

  /** @returns {{ id: string, section: string | null } | null} */
  function rememberedRun() {
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (!raw) return null;
      let saved;
      try {
        saved = JSON.parse(raw);
      } catch {
        saved = { id: raw, section: null };
      }
      if (typeof saved?.id !== 'string') return null;
      return { id: saved.id, section: saved.section ?? null };
    } catch {
      return null;
    }
  }

  /** The agent text belongs to one run: it goes when another run is adopted, opened or ends. */
  function clearAgentText() {
    agentText = null;
    agentExpires = null;
  }

  /** The tool button tells that suggestions are ready, while the panel is closed. */
  function markReady() {
    button.classList.add('ai-tool-ready');
    button.setAttribute('aria-label', `${t('aiMapButton')}, ${t('aiToolReady')}`);
  }

  function clearReady() {
    button.classList.remove('ai-tool-ready');
    button.removeAttribute('aria-label');
  }

  /**
   * Follows a run on the server. `mine` runs are remembered in this tab; a run another person
   * started is followed only after the panel is opened, and is not remembered.
   */
  function adoptRun(id, savedSection, mine) {
    run = { id, status: 'running', crops_done: 0, crops_total: 0, cost_usd: 0 };
    clearAgentText();
    section = savedSection ?? section;
    otherRunId = null;
    items = [];
    selectedId = null;
    onMapCount = 0;
    pollDelay = POLL_MS;
    view = 'running';
    if (mine) rememberRun(id, section);
    // The first poll comes at once: it says whether the run is an agent run, which has its own view.
    schedulePoll(0);
  }

  // ---- availability ---------------------------------------------------------------

  async function refresh() {
    if (!deps.canWrite || destroyed) return;
    try {
      const res = await api(apiBase, { signal: deps.signal });
      available = Boolean(res.available);
      enabled = Boolean(res.enabled);
      // The tool is shown with the switch; the estimate needs the server's key.
      button.hidden = !enabled;
      recentRuns = res.recent_runs ?? [];
      const active = res.active_run_id ?? null;
      if (!active) {
        otherRunId = null;
        return;
      }
      if (run?.id === active) return;
      const saved = rememberedRun();
      if (saved && saved.id === active) {
        // This tab started the run (before a reload): the panel opens on its running view.
        adoptRun(active, saved.section, true);
        open = true;
        renderPanel();
      } else {
        // Someone else's run: the panel stays closed until somebody opens it.
        otherRunId = active;
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      available = false;
      button.hidden = true;
    }
  }

  // ---- panel ----------------------------------------------------------------------

  function openPanel() {
    open = true;
    clearReady();
    if (!run && otherRunId) adoptRun(otherRunId, null, false);
    else if (run?.status === 'running') view = run.executor === 'agent' ? 'agent' : 'running';
    else if (items.length > 0) view = 'results';
    else if (view === 'results' || view === 'running') view = 'area';
    renderPanel();
    if (view === 'area') refreshEarlier();
  }

  /** The ended runs are fetched again when the area view opens, so the list is current. */
  function refreshEarlier() {
    void refresh().then(() => {
      if (open && view === 'area') renderPanel();
    });
  }

  function closePanel() {
    cancelActiveDrag();
    open = false;
    renderPanel();
  }

  function setMessage(text) {
    message = text;
    // The zoomed view covers the panel, so it shows the same message.
    zoom?.say(text);
    renderPanel();
  }

  /**
   * Rebuilds the panel. The focus (by its data-focus-key) and the scroll position are put back,
   * so a re-render does not drop the person's place.
   */
  function renderPanel() {
    zoom?.refresh();
    panel.hidden = !open;
    panel.dataset.view = view;
    if (!open) return;
    const active = document.activeElement;
    const focusKey = panel.contains(active) ? active.getAttribute('data-focus-key') : null;
    const scroll = panel.scrollTop;
    const body = [
      h('div', { class: 'ai-panel-head' }, [
        h('h2', { text: t('aiTitle') }),
        h('button', {
          type: 'button',
          class: 'ai-close',
          'data-focus-key': 'close',
          'aria-label': t('aiClose'),
          title: t('aiClose'),
          text: '×',
          on: { click: closePanel },
        }),
      ]),
    ];
    // An agent run that is still being followed is shown in its own view, never the server's.
    const shown = view === 'running' && run?.executor === 'agent' ? 'agent' : view;
    if (shown === 'area') body.push(...areaView());
    else if (shown === 'estimate') body.push(...estimateView());
    else if (shown === 'running') body.push(...runningView());
    else if (shown === 'processing') body.push(...processingView());
    else if (shown === 'agent') body.push(...agentView());
    else body.push(...resultsView());
    if (message) body.push(h('p', { class: 'ai-message', role: 'status', text: message }));
    // replaceChildren turns null, undefined and false into the text "null" etc., so only nodes go in.
    panel.replaceChildren(...body.filter((node) => node instanceof Node));
    panel.scrollTop = scroll;
    if (focusKey) {
      const node = panel.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`);
      if (node && !node.disabled) node.focus({ preventScroll: true });
    }
    deps.requestRender();
  }

  function areaView() {
    const target = bgTarget();
    const sections = sectionList();
    const select = h(
      'select',
      {
        id: 'ai-section',
        'data-focus-key': 'section-pick',
        'aria-label': t('aiSectionLabel'),
        on: {
          change: (e) => {
            const label = e.target.value;
            section = label || null;
            const found = sections.find((s) => s.label === section);
            area = found ? bounds(found.points) : null;
            message = '';
            renderPanel();
          },
        },
      },
      [
        h('option', { value: '', text: t('aiChooseSection') }),
        ...sections.map((s) =>
          h('option', { value: s.label, text: s.label, selected: s.label === section }),
        ),
      ],
    );
    const out = [
      h('p', { text: t('aiAreaIntro') }),
      h('label', { for: 'ai-section', text: t('aiSectionLabel') }),
      select,
      h('button', {
        type: 'button',
        'data-focus-key': 'draw-area',
        text: t('aiDrawArea'),
        on: {
          click: () => {
            section = null;
            area = null;
            deps.setTool('aiarea');
            message = t('aiDrawAreaHint');
            renderPanel();
          },
        },
      }),
      area
        ? h('p', { class: 'ai-area-note', text: t('aiAreaChosen') })
        : h('p', { class: 'ai-area-note', text: t('aiAreaNone') }),
    ];
    if (!target) out.push(h('p', { class: 'ai-message', text: t('aiNoBackground') }));
    const ready = Boolean(area && target);
    // With the server's key the estimate is the primary action; without it the agent is.
    if (available) {
      out.push(
        h('button', {
          type: 'button',
          class: 'ai-primary',
          'data-focus-key': 'estimate',
          text: t('aiEstimate'),
          disabled: !ready || undefined,
          on: { click: () => void estimateArea() },
        }),
      );
    }
    out.push(
      h('button', {
        type: 'button',
        class: available ? undefined : 'ai-primary',
        'data-focus-key': 'give-agent',
        text: t('aiGiveAgent'),
        disabled: !ready || busy || undefined,
        on: { click: () => void giveToAgent() },
      }),
      h('p', { class: 'ai-notice', text: t('aiAgentNotice') }),
    );
    const earlier = earlierRunsView();
    if (earlier) out.push(earlier);
    const saved = rememberedRun();
    if (saved && items.length === 0 && !recentRuns.some((r) => r.id === saved.id)) {
      out.push(
        h('button', {
          type: 'button',
          'data-focus-key': 'load-previous',
          text: t('aiLoadPrevious'),
          on: { click: () => void loadPrevious() },
        }),
      );
    }
    return out;
  }

  /** The ended runs of this graveyard that have suggestions, each with a way to open it. */
  function earlierRunsView() {
    if (recentRuns.length === 0) return null;
    return h('section', { class: 'ai-earlier', 'aria-label': t('aiEarlierRuns') }, [
      h('h3', { text: t('aiEarlierRuns') }),
      h(
        'ul',
        { class: 'ai-earlier-list' },
        recentRuns.map((r) =>
          h('li', { 'data-run': r.id }, [
            h('span', {
              text: t('aiEarlierRun', {
                date: formatDateTime(r.created_at),
                n: r.suggestions,
                way: r.executor === 'agent' ? t('aiWayAgent') : t('aiWayServer'),
              }),
            }),
            ' ',
            h('button', {
              type: 'button',
              'data-focus-key': `earlier:${r.id}`,
              text: t('aiOpenEarlier'),
              on: { click: () => void openEarlier(r.id) },
            }),
          ]),
        ),
      ),
    ]);
  }

  function estimateView() {
    const e = estimate;
    const reasonKey = e.allowed ? null : `aiNotAllowed_${e.reason ?? 'run_limit'}`;
    return [
      h('dl', { class: 'ai-estimate' }, [
        h('dt', { text: t('aiEstimateCropsLabel') }),
        h('dd', { text: String(e.crops) }),
        h('dt', { text: t('aiEstimateCostLabel') }),
        h('dd', { text: t('aiUsd', { n: fmt(e.estimated_usd) }) }),
        h('dt', { text: t('aiEstimateHighLabel') }),
        h('dd', { text: t('aiUsd', { n: fmt(e.highest_usd) }) }),
        h('dt', { text: t('aiEstimateMaxLabel') }),
        h('dd', { text: t('aiUsd', { n: fmt(e.max_run_usd) }) }),
        h('dt', { text: t('aiEstimateMonthLabel') }),
        h('dd', { text: t('aiUsd', { n: fmt(e.month_left_usd) }) }),
      ]),
      h('p', { class: 'ai-notice', text: t('aiSendNotice') }),
      reasonKey ? h('p', { class: 'ai-message', text: t(reasonKey) }) : null,
      h('div', { class: 'ai-actions' }, [
        h('button', {
          type: 'button',
          class: 'ai-primary',
          'data-focus-key': 'start',
          text: t('aiStart'),
          disabled: !e.allowed || undefined,
          on: { click: () => void startRun() },
        }),
        h('button', {
          type: 'button',
          'data-focus-key': 'estimate-cancel',
          text: t('aiCancelEstimate'),
          on: {
            click: () => {
              estimate = null;
              view = 'area';
              message = '';
              renderPanel();
            },
          },
        }),
      ]),
    ];
  }

  /** The agent view: the text (in memory), the progress and the buttons. */
  function agentView() {
    return agentPanelNodes({
      text: agentText,
      expiresAt: agentExpires,
      done: run?.crops_done ?? 0,
      total: run?.crops_total ?? 0,
      canWrite: deps.canWrite,
      busy,
      onCopy: (field) => void copyAgentText(field),
      onNewText: () => void newAgentText(),
      onCancel: () => void cancelRun(),
    });
  }

  function runningView() {
    const total = run?.crops_total ?? 0;
    const done = run?.crops_done ?? 0;
    return [
      h('p', { role: 'status', text: t('aiRunning', { done, total }) }),
      h('p', { text: t('aiRunCost', { cost: fmt(run?.cost_usd ?? 0) }) }),
      h('p', { class: 'ai-notice', text: t('aiRunLeaveNotice') }),
      h('button', {
        type: 'button',
        'data-focus-key': 'cancel-run',
        text: t('aiRunCancel'),
        on: { click: () => void cancelRun() },
      }),
    ];
  }

  function processingView() {
    return [
      h('p', {
        role: 'status',
        text: t('aiProcessing', { done: processing.done, total: processing.total }),
      }),
    ];
  }

  /** Suggestions that may be the same row as another one are never in "accept clear". */
  function isClear(it) {
    return it.reasons.length === 0 && !it.dup?.level && it.section && canAccept(it);
  }

  function clearCount() {
    return items.filter(isClear).length;
  }

  /** Marks the duplicates again over the items left and the ones accepted, and counts the rows. */
  function refreshDuplicates() {
    markDuplicates(items.concat(acceptedItems));
    uniqueRows = new Set(items.map((it) => it.dup?.group)).size;
  }

  /** How a suggestion is named on its card and in the notes: its label, or its place in the list. */
  function rowName(it) {
    return it.label || String(items.indexOf(it) + 1);
  }

  function summaryText() {
    const checkCount = items.filter((it) => it.reasons.length > 0).length;
    return [
      t('aiResultsSummary', { n: items.length, check: checkCount, onMap: onMapCount }),
      t('aiResultsUnique', { n: items.length, u: uniqueRows }),
    ].join(' · ');
  }

  /**
   * Selects the previous or next suggestion and frames it on the map. Cycles through the list, so
   * the last one is followed by the first.
   */
  function stepItem(delta) {
    if (items.length === 0) return;
    const i = items.findIndex((x) => x.id === selectedId);
    const n = items.length;
    const next = items[i < 0 ? (delta > 0 ? 0 : n - 1) : (i + delta + n) % n];
    select(next.id);
    const b = boundsOf(next.corners);
    deps.frame?.({ minX: b.x0, minY: b.y0, maxX: b.x1, maxY: b.y1 });
  }

  function resultsView() {
    const sections = sectionList();
    const out = [h('p', { class: 'ai-summary', text: summaryText() })];
    if (items.length === 0) out.push(h('p', { text: t('aiResultsEmpty') }));
    if (items.length > 0) {
      out.push(
        h('div', { class: 'ai-actions' }, [
          h('button', {
            type: 'button',
            'data-focus-key': 'prev-item',
            text: t('aiPrevItem'),
            on: { click: () => stepItem(-1) },
          }),
          h('button', {
            type: 'button',
            'data-focus-key': 'next-item',
            text: t('aiNextItem'),
            on: { click: () => stepItem(1) },
          }),
        ]),
      );
    }
    out.push(
      h('div', { class: 'ai-actions' }, [
        h('button', {
          type: 'button',
          class: 'ai-primary',
          'data-focus-key': 'accept-clear',
          text: t('aiAcceptClear', { n: clearCount() }),
          hidden: clearCount() === 0,
          disabled: !deps.canWrite || undefined,
          on: { click: () => acceptClear() },
        }),
        h('button', {
          type: 'button',
          'data-focus-key': 'new-area',
          text: t('aiNewArea'),
          on: {
            click: () => {
              cancelActiveDrag();
              view = 'area';
              message = '';
              renderPanel();
              refreshEarlier();
            },
          },
        }),
      ]),
    );
    if (run?.id) {
      out.push(
        h('div', { class: 'ai-actions' }, [
          h('button', {
            type: 'button',
            'data-focus-key': 'zoom',
            text: t('aiZoomButton'),
            on: { click: () => openZoom() },
          }),
        ]),
      );
    }
    out.push(
      h(
        'ol',
        { class: 'ai-list', 'aria-label': t('aiListLabel') },
        items.map((it) => itemView(it, sections)),
      ),
    );
    return out;
  }

  function titleView(it) {
    const check = it.reasons.length > 0;
    return h(
      'button',
      {
        type: 'button',
        class: 'ai-item-title',
        'data-focus-key': `title:${it.id}`,
        'aria-pressed': String(it.id === selectedId),
        on: { click: () => select(it.id, { fit: true }) },
      },
      [
        h('strong', { text: t('aiRowTitle', { n: rowName(it) }) }),
        check ? h('span', { class: 'ai-check-mark', text: `! ${t('aiCheckBadge')}` }) : null,
      ],
    );
  }

  /** The neutral line on every card about its corners: no corner is certain. */
  function cornerNoteView(it) {
    return h('p', {
      class: 'ai-corner-note',
      text: t(cornerNoteKey({ source: it.cornerSource, adjusted: it.adjusted })),
    });
  }

  /** Names the suggestions this one may be the same row as. Nothing is dropped: the person decides. */
  function duplicateView(it) {
    const level = it.dup?.level;
    if (!level) return null;
    const partners = level === 'likely' ? it.dup.likely : it.dup.possible;
    const pending = partners.filter((o) => items.includes(o));
    if (pending.length === 0) {
      if (!partners.some((o) => acceptedItems.includes(o))) return null;
      return h('p', { class: 'ai-dup', text: t('aiDupAccepted') });
    }
    const list = pending.map((o) => rowName(o)).join(', ');
    return h('p', {
      class: 'ai-dup',
      text: t(level === 'likely' ? 'aiDupLikely' : 'aiDupPossible', { list }),
    });
  }

  /** A row read in parts: its two pieces came from neighbouring images and were joined. */
  function partsView(it) {
    if (!it.parts) return null;
    return h('p', { class: 'ai-parts', text: t('aiPartsNote') });
  }

  function reasonsView(it) {
    if (it.reasons.length === 0) return null;
    return h(
      'ul',
      { class: 'ai-reasons' },
      it.reasons.map((r) => h('li', { text: t(`aiReason_${r}`) })),
    );
  }

  function rereadingView(it) {
    if (!it.measuring) return null;
    return h('p', { class: 'ai-notice ai-rereading', role: 'status', text: t('aiRereading') });
  }

  function itemView(it, sections) {
    const selected = it.id === selectedId;
    return h(
      'li',
      {
        class: `ai-item${it.reasons.length ? ' is-check' : ''}${selected ? ' is-selected' : ''}`,
        'data-ai-item': it.id,
        'aria-current': selected ? 'true' : undefined,
        on: {
          // Clicks on the fields and buttons do their own work; only the rest selects the row.
          click: (e) => {
            if (e.target.closest?.('input, select, button, label')) return;
            select(it.id, { fit: true });
          },
        },
      },
      [
        titleView(it),
        h('label', { class: 'ai-field' }, [
          h('span', { text: t('aiCountLabel') }),
          h('input', {
            type: 'number',
            min: '1',
            max: '200',
            inputmode: 'numeric',
            'data-focus-key': `count:${it.id}`,
            value: it.count ?? '',
            on: {
              change: (e) => {
                const n = Number(e.target.value);
                it.userCount = Number.isInteger(n) && n >= 1 && n <= 200 ? n : null;
                refreshReasons();
                // Shows the count in use: the typed one, or the read one when the typed one is not valid.
                e.target.value = String(it.count ?? '');
              },
            },
          }),
        ]),
        h('label', { class: 'ai-field' }, [
          h('span', { text: t('aiSectionLabel') }),
          h(
            'select',
            {
              'data-focus-key': `section:${it.id}`,
              on: {
                change: (e) => {
                  it.section = e.target.value || null;
                  refreshReasons();
                },
              },
            },
            [
              h('option', { value: '', text: t('aiNoSectionChosen'), selected: !it.section }),
              ...sections.map((s) =>
                h('option', { value: s.label, text: s.label, selected: s.label === it.section }),
              ),
            ],
          ),
        ]),
        rereadingView(it),
        cornerNoteView(it),
        duplicateView(it),
        partsView(it),
        reasonsView(it),
        h('div', { class: 'ai-actions' }, [
          h('button', {
            type: 'button',
            class: 'ai-primary',
            'data-focus-key': `accept:${it.id}`,
            text: t('aiAccept'),
            disabled: !deps.canWrite || !canAccept(it) || undefined,
            on: {
              click: (e) => {
                e.stopPropagation();
                accept(it);
              },
            },
          }),
          h('button', {
            type: 'button',
            'data-focus-key': `adjust:${it.id}`,
            text: it.adjusting ? t('aiAdjustDone') : t('aiAdjust'),
            'aria-pressed': String(Boolean(it.adjusting)),
            on: {
              click: (e) => {
                e.stopPropagation();
                it.adjusting = !it.adjusting;
                selectedId = it.id;
                renderPanel();
                if (it.adjusting) fitPoints(it.corners);
              },
            },
          }),
          h('button', {
            type: 'button',
            'data-focus-key': `reject:${it.id}`,
            text: t('aiReject'),
            on: {
              click: (e) => {
                e.stopPropagation();
                rejectItem(it);
              },
            },
          }),
        ]),
      ],
    );
  }

  function fitPoints(points) {
    if (!points?.length || !deps.fitBox) return;
    const box = boundsOf(points);
    const avoid = open && !panel.hidden ? panel.getBoundingClientRect() : null;
    deps.fitBox({ minX: box.x0, minY: box.y0, maxX: box.x1, maxY: box.y1 }, avoid);
  }

  /**
   * Updates the selected row in place: classes only, so the list is not rebuilt and the focus
   * in it stays where it is.
   */
  function select(id, { fit = false } = {}) {
    selectedId = id;
    markSelected();
    const node = panel.querySelector(`[data-ai-item="${CSS.escape(String(id))}"]`);
    node?.scrollIntoView?.({ block: 'nearest' });
    if (fit) {
      const it = items.find((x) => x.id === id);
      if (it) fitPoints(it.corners);
    }
    deps.requestRender();
  }

  function markSelected() {
    for (const li of panel.querySelectorAll('[data-ai-item]')) {
      const on = li.getAttribute('data-ai-item') === String(selectedId);
      li.classList.toggle('is-selected', on);
      if (on) li.setAttribute('aria-current', 'true');
      else li.removeAttribute('aria-current');
      li.querySelector('.ai-item-title')?.setAttribute('aria-pressed', String(on));
    }
  }

  /**
   * After a count or section change: review every suggestion again and update the list in place
   * (the item being typed in keeps its focus).
   */
  function refreshReasons() {
    for (const it of items) recount(it);
    if (!panel.querySelector('.ai-summary')) return renderPanel();
    panel.querySelector('.ai-summary').textContent = summaryText();
    const accept = panel.querySelector('[data-focus-key="accept-clear"]');
    if (accept) {
      accept.textContent = t('aiAcceptClear', { n: clearCount() });
      accept.hidden = clearCount() === 0;
      accept.disabled = !deps.canWrite;
    }
    for (const it of items) patchItem(it);
    deps.requestRender();
  }

  /** Replaces the title, reasons and re-reading note of one item; its fields are not touched. */
  function patchItem(it) {
    const li = panel.querySelector(`[data-ai-item="${CSS.escape(String(it.id))}"]`);
    if (!li) return;
    const check = it.reasons.length > 0;
    li.classList.toggle('is-check', check);
    li.querySelector('.ai-item-title')?.replaceWith(titleView(it));
    li.querySelector('.ai-reasons')?.remove();
    li.querySelector('.ai-rereading')?.remove();
    li.querySelector('.ai-corner-note')?.remove();
    li.querySelector('.ai-dup')?.remove();
    li.querySelector('.ai-parts')?.remove();
    const before = li.querySelector('.ai-actions');
    const extra = [
      rereadingView(it),
      cornerNoteView(it),
      duplicateView(it),
      partsView(it),
      reasonsView(it),
    ].filter(Boolean);
    if (before) before.before(...extra);
    const accept = li.querySelector(`[data-focus-key="accept:${CSS.escape(String(it.id))}"]`);
    if (accept) accept.disabled = !deps.canWrite || !canAccept(it) || undefined;
    markSelected();
  }

  // ---- estimate and run -----------------------------------------------------------

  function currentRect() {
    const target = bgTarget();
    if (!target) return { error: 'aiNoBackground' };
    if (!area) return { error: 'aiAreaNone' };
    const rect = bgRect(area, target);
    if (rect.width < MIN_AREA_BG_PX || rect.height < MIN_AREA_BG_PX) {
      return { error: 'aiAreaTooSmall' };
    }
    return { rect, target };
  }

  /**
   * Gives the chosen area to an agent: the server makes the run and returns the text once. The
   * rows already on the map inside the area are sent as known rows (section and label only).
   */
  async function giveToAgent() {
    if (busy) return;
    const current = currentRect();
    if (current.error) return setMessage(t(current.error));
    const source = sourceOf(current.target.item);
    const known = knownRowsIn(deps.doc(), { rect: current.rect, geo: geoOf(current.target.item) });
    busy = true;
    renderPanel();
    let res;
    try {
      res = await api(`${apiBase}/agent-runs`, {
        method: 'POST',
        body: { source, rect: current.rect, known_rows: known },
        signal: deps.signal,
      });
    } catch (err) {
      busy = false;
      if (err instanceof ApiError && err.status === 409) {
        await refresh();
        if (otherRunId) adoptRun(otherRunId, null, false);
        setMessage(t('aiRunAlreadyRunning'));
        return;
      }
      setMessage(errorText(err));
      return;
    }
    busy = false;
    run = { ...res.run, source: res.run.source ?? source };
    rememberRun(run.id, section);
    agentText = res.agent.instructions;
    agentExpires = res.agent.expires_at;
    items = [];
    selectedId = null;
    onMapCount = 0;
    pollDelay = POLL_MS;
    view = 'agent';
    message = '';
    estimate = null;
    renderPanel();
    schedulePoll(nextDelay());
  }

  /** Copies the text. On failure the field stays selected and the panel is not rebuilt. */
  async function copyAgentText(field) {
    const ok = await copyText(agentText ?? '', field);
    message = ok ? t('aiAgentCopied') : t('aiCopyFailed');
    const status = panel.querySelector('.ai-message');
    if (status) status.textContent = message;
    else renderPanel();
  }

  /** A new key and text for this run. The old text stops working at once. */
  async function newAgentText() {
    if (!run || busy) return;
    busy = true;
    renderPanel();
    try {
      const res = await api(`${apiBase}/runs/${encodeURIComponent(run.id)}/agent-key`, {
        method: 'POST',
        signal: deps.signal,
      });
      busy = false;
      agentText = res.agent.instructions;
      agentExpires = res.agent.expires_at;
      view = 'agent';
      message = t('aiNewTextDone');
      renderPanel();
    } catch (err) {
      busy = false;
      setMessage(errorText(err));
    }
  }

  /** Opens an earlier run from the list. Its section is not known, so the whole map is used. */
  async function openEarlier(id) {
    clearAgentText();
    try {
      const res = await api(`${apiBase}/runs/${encodeURIComponent(id)}`, {
        signal: deps.signal,
      });
      section = null;
      area = null;
      run = res.run;
      if (run.status === 'running') {
        adoptRun(run.id, null, false);
        renderPanel();
        return;
      }
      await showFinished(run);
    } catch (err) {
      setMessage(errorText(err));
    }
  }

  async function estimateArea() {
    const current = currentRect();
    if (current.error) return setMessage(t(current.error));
    try {
      estimate = await api(`${apiBase}/estimate`, {
        method: 'POST',
        body: { source: sourceOf(current.target.item), rect: current.rect },
        signal: deps.signal,
      });
      view = 'estimate';
      message = '';
      renderPanel();
    } catch (err) {
      setMessage(errorText(err));
    }
  }

  async function startRun() {
    const current = currentRect();
    if (current.error || !estimate) return setMessage(t(current.error ?? 'aiAreaNone'));
    const source = sourceOf(current.target.item);
    try {
      const res = await api(`${apiBase}/runs`, {
        method: 'POST',
        body: { source, rect: current.rect, confirmed_usd: estimate.estimated_usd },
        signal: deps.signal,
      });
      run = { ...res.run, source: res.run.source ?? source };
      rememberRun(run.id, section);
      items = [];
      selectedId = null;
      onMapCount = 0;
      pollDelay = POLL_MS;
      view = 'running';
      message = '';
      estimate = null;
      renderPanel();
      schedulePoll(POLL_MS);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // Either a run is already active or the estimate changed; the server state tells which.
        await refresh();
        if (run?.status === 'running') {
          view = 'running';
          setMessage(t('aiRunAlreadyRunning'));
        } else if (otherRunId) {
          adoptRun(otherRunId, null, false);
          setMessage(t('aiRunAlreadyRunning'));
        } else {
          view = 'area';
          estimate = null;
          setMessage(t('aiEstimateChanged'));
        }
        return;
      }
      setMessage(errorText(err));
    }
  }

  async function cancelRun() {
    if (!run) return;
    try {
      const res = await api(`${apiBase}/runs/${encodeURIComponent(run.id)}/cancel`, {
        method: 'POST',
        signal: deps.signal,
      });
      run = { ...(res.run ?? { ...run, status: 'cancelled' }), source: run.source };
      clearAgentText();
    } catch (err) {
      setMessage(errorText(err));
      return;
    }
    schedulePoll(0);
  }

  async function pollRun() {
    if (!run || destroyed) return;
    const id = run.id;
    try {
      const res = await api(`${apiBase}/runs/${encodeURIComponent(id)}`, {
        signal: deps.signal,
      });
      if (destroyed || run?.id !== id) return;
      run = { ...res.run, source: res.run.source ?? run.source };
      pollDelay = POLL_MS;
      // After a reload an agent run is followed from the running view: it shows the agent view.
      if (run.executor === 'agent' && view === 'running') view = 'agent';
      if (run.status === 'running') {
        // The picture may be moved while a run goes on: the results are checked when they load.
        // The agent text is not rebuilt on each poll, so its selection stays.
        if (view === 'agent') updateAgentProgress();
        else renderPanel();
        schedulePoll(nextDelay());
        return;
      }
      stopPolling();
      await showFinished(run);
    } catch (err) {
      if (err?.name === 'AbortError' || destroyed) return;
      if (err instanceof ApiError && err.status === 404) {
        run = null;
        rememberRun(null);
        stopPolling();
        view = 'area';
        setMessage(errorText(err));
        return;
      }
      pollDelay = Math.min(POLL_MAX_MS, pollDelay * 2);
      schedulePoll(pollDelay);
    }
  }

  /** Updates the progress line of the agent view in place. */
  function updateAgentProgress() {
    const node = panel.querySelector('[data-agent-progress]');
    if (!node) return renderPanel();
    node.textContent = t('aiAgentProgress', {
      done: run?.crops_done ?? 0,
      total: run?.crops_total ?? 0,
    });
  }

  /** A run that has ended: its error, or its suggestions read in the browser. */
  async function showFinished(finished) {
    // The run has ended: its text and key are no longer of use.
    clearAgentText();
    if (!open && finished.status !== 'failed' && (finished.suggestions ?? []).length > 0) {
      markReady();
    }
    if (finished.status === 'failed') {
      rememberRun(null);
      view = 'area';
      setMessage(
        finished.error_code === 'background_missing'
          ? t('aiBackgroundMissing')
          : t('aiRunFailed', { code: runErrorText(finished.error_code) }),
      );
      return;
    }
    await loadResults(finished);
  }

  async function loadPrevious() {
    const saved = rememberedRun();
    if (!saved) return;
    clearAgentText();
    try {
      const res = await api(`${apiBase}/runs/${encodeURIComponent(saved.id)}`, {
        signal: deps.signal,
      });
      run = res.run;
      section = saved.section;
      if (run.status === 'running') {
        adoptRun(run.id, saved.section, true);
        renderPanel();
        return;
      }
      await showFinished(run);
    } catch (err) {
      rememberRun(null);
      setMessage(errorText(err));
    }
  }

  // ---- results ----------------------------------------------------------------------

  /**
   * Reads each suggestion in the browser, one at a time, so the page stays usable. The results
   * belong to the background the run was made for; another one gives a message and no list.
   */
  async function loadResults(finished) {
    const target = bgTarget();
    if (!target || !sourceMatches(finished, target.item)) {
      items = [];
      selectedId = null;
      view = 'area';
      setMessage(t('aiPickSameBackground'));
      return;
    }
    const list = finished.suggestions ?? [];
    view = 'processing';
    processing = { done: 0, total: list.length };
    renderPanel();
    const chosen = section ? sectionList().find((s) => s.label === section) : null;
    const out = [];
    onMapCount = 0;
    for (let i = 0; i < list.length; i++) {
      if (destroyed) return;
      const current = bgTarget();
      if (!current || !sourceMatches(finished, current.item)) {
        items = [];
        selectedId = null;
        view = 'area';
        setMessage(t('aiPickSameBackground'));
        return;
      }
      const item = await analyse(list[i], current, chosen);
      if (item === 'onMap') onMapCount += 1;
      else if (item) out.push(item);
      processing = { done: i + 1, total: list.length };
      renderPanel();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    // A row rejected earlier stays out. A row accepted earlier that is not on the map now (its
    // draft was not saved) comes back as waiting, since analyse() already left out rows on the map.
    const decided = await api(`${apiBase}/runs/${encodeURIComponent(finished.id)}/decisions`).catch(
      () => ({ decisions: {} }),
    );
    // Another run was opened while this one was read: its list must not replace this one.
    if (run && run.id !== finished.id) return;
    const local = localDecisions.runId === finished.id ? localDecisions.decisions : {};
    const known = { ...(decided.decisions ?? {}), ...local };
    items = out.filter((it) => known[it.id] !== 'rejected');
    acceptedItems = [];
    acceptedOwn.clear();
    refreshDuplicates();
    for (const it of items) recount(it);
    selectedId = null;
    view = 'results';
    if (finished.status === 'cancelled') message = t('aiRunCancelledNote');
    else if (finished.error_code === 'agent_expired') message = t('aiAgentExpiredNote');
    else if (finished.status === 'stopped') message = t('aiRunStoppedNote');
    else message = '';
    renderPanel();
    if (items.length > 0) fitPoints(items.flatMap((it) => it.corners));
  }

  /**
   * One suggestion as a review item: the rough outline, or the corner finder's corners when it is
   * confident and agrees with the rough outline (see chooseOutline; either way they are a
   * suggestion to check), start from the first grave,
   * the divider count, and the reasons to check it.
   * Returns null when it falls outside the chosen section, or 'onMap' when it is already a row.
   */
  async function analyse(s, target, chosen) {
    const item = target.item;
    const scale = item.scale || 1;
    // The server's corners, in map units: this outline is the default for the row.
    const rough = pointsOf(s.corners).map((p) => ({
      x: item.dx + p.x * scale,
      y: item.dy + p.y * scale,
    }));
    const aiRect = boundsOf(rough);
    const angle = Number(s.angle_deg) || 0;
    const centre = { x: (aiRect.x0 + aiRect.x1) / 2, y: (aiRect.y0 + aiRect.y1) / 2 };
    if (chosen && !pointInPolygon(centre, chosen.points)) return null;

    let corners = rough;
    let cornerSource = 'ai';
    // Half of the patch needed to see the whole row, in background pixels.
    const halfBg = Math.max(aiRect.x1 - aiRect.x0, aiRect.y1 - aiRect.y0) / scale / 2 + 40;
    // A row longer than the largest patch keeps the rough box, and its corners stay uncertain.
    if (halfBg <= MAX_PATCH_HALF_BG_PX) {
      const patch = await deps.samplePatchAsync(centre, halfBg);
      if (patch) {
        const toPatch = (p) => ({
          x: (p.x - item.dx) / scale - patch.originBx,
          y: (p.y - item.dy) / scale - patch.originBy,
        });
        const toMap = (p) => ({
          x: item.dx + (patch.originBx + p.x) * scale,
          y: item.dy + (patch.originBy + p.y) * scale,
        });
        const found = findRowCorners(
          { data: patch.gray, width: patch.w, height: patch.h },
          rough.map(toPatch),
          // The AI's corners are meant as exact, and its count tells where the row ends.
          { loose: 0, graveCount: s.graves ?? null },
        );
        if (found?.corners?.length === 4) {
          corners = found.corners.map(toMap);
          cornerSource = 'finder';
        }
      }
    }
    // Overlap is a property of the polygon, not of which corner starts it, so the corners as found do.
    const doc = deps.doc();
    if (overlapsExistingRow(doc, corners)) return 'onMap';

    const candidate = {
      id: s.id,
      suggestion: s,
      angle,
      firstGrave: s.first_grave,
      aiCorners: rough,
      geo: geoOf(item),
      // The corners as found. Every start and axis is derived from these, never from each other.
      baseCorners: corners.map((p) => ({ x: p.x, y: p.y })),
      corners,
      startKnown: false,
      ends: null,
      endsManual: false,
      measured: null,
      cornerSource,
      adjusted: false,
      ...newItemState(),
      userCount: null,
      section: sectionAt(doc, centre) ?? chosen?.label ?? null,
      label: s.label ?? '',
      adjusting: false,
      count: null,
      widths: [],
      reasons: [],
      // Set when the row was joined from two pieces read in different images.
      parts: Boolean(s.parts),
    };
    await measure(candidate);
    return candidate;
  }

  /** Opens the zoomed review of the current run, over the page, apart from the map. */
  /**
   * Decisions made in this page, per run: they hold for this page even when a save fails, and
   * they are merged over what the server says when the results are read again.
   */
  let localDecisions = { runId: null, decisions: {} };

  /**
   * Keeps decisions of the run (accepted or rejected) with the run, so that a reload does not turn
   * them back into waiting rows. A failed save says so; the decisions still hold in the page.
   * @param {Record<string, 'accepted' | 'rejected'>} changes
   */
  function saveDecisions(changes) {
    if (!run?.id) return;
    if (localDecisions.runId !== run.id) localDecisions = { runId: run.id, decisions: {} };
    Object.assign(localDecisions.decisions, changes);
    api(`${apiBase}/runs/${encodeURIComponent(run.id)}/decisions`, {
      method: 'PUT',
      body: { decisions: changes },
    }).catch(() => setMessage(t('aiDecisionNotSaved')));
  }

  /** The "Olen tarkistanut" comment sits above openZoom, which opens the zoomed review. */
  function openZoom() {
    const id = run?.id;
    if (!id) return;
    closeZoom();
    const base = `${apiBase}/runs/${encodeURIComponent(id)}`;
    const opener = document.activeElement;
    const cropView = openCropView({
      // The zoomed view decides on the same rows as the list, through the same functions.
      review: {
        // While the results are read again, nothing can be decided: the list is not shown then.
        pending: () => (view === 'results' ? items : []),
        // The row's centre in background pixels, where the crops are placed.
        centre: (it) => {
          const g = it.geo ?? geoOf(it);
          const pts = it.aiCorners ?? [];
          if (pts.length === 0) return null;
          const cx = pts.reduce((a, p) => a + p.x, 0) / pts.length;
          const cy = pts.reduce((a, p) => a + p.y, 0) / pts.length;
          return { x: (cx - g.dx) / g.scale, y: (cy - g.dy) / g.scale };
        },
        canAccept: (it) => Boolean(deps.canWrite) && canAccept(it),
        accept: (it) => accept(it),
        reject: (it) => rejectItem(it),
        // A corner dragged in the zoomed review: the same drag as a map handle, from background px.
        moveCorner: (it, index, bg, phase) => moveCornerFromZoom(it, index, bg, phase),
        // The item's corners in background px, so a handle can find the corner it moves.
        cornersBg: (it) => (it.corners ?? []).map((p) => mapToBg(it.geo ?? geoOf(it), p)),
        // The item's original corners (as found, before any drag), in background px: a row matches its item by these.
        originBg: (it) => (it.aiCorners ?? []).map((p) => mapToBg(it.geo ?? geoOf(it), p)),
        // The side the first grave is on, and changing it: the row is measured again on that side.
        // Told when an item's corners or start changed, so the zoomed view can draw them again.
        subscribe: (fn) => {
          changeListeners.add(fn);
          return () => changeListeners.delete(fn);
        },
        canEdit: () => Boolean(deps.canWrite),
        // The sides a first grave can be on for this row: left or right on a flat row, top or bottom on a steep one.
        startSides: (it) => startSidesOf(it),
        firstGrave: (it) => it.firstGrave ?? null,
        // The grave divisions of a row, as segments in background px: one per grave edge, cut at the
        // cumulative share of the widths. Only ratios of the widths are used, so their unit does not matter.
        graveLines: (it) => graveLinesOf(it, it.geo ?? geoOf(it)),
        setFirstGrave: (it, side) => setFirstGrave(it, side),
      },
      list: () => api(`${base}/crops`),
      image: (n, signal) => apiBlob(`${base}/crops/${n}/image`, { signal }),
      onClose: () => {
        closeZoom();
        // Focus goes back to the button that opened the view, if it is still there.
        if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
      },
    });
    zoom = cropView;
    document.body.append(cropView.node);
    cropView.node.querySelector('button')?.focus();
  }

  /**
   * One step of a corner drag in the zoomed review. 'move' starts the drag on the first step and
   * updates the corner in map units; 'end' measures it, as a map handle does; 'cancel' restores it.
   */
  function moveCornerFromZoom(it, index, bg, phase) {
    if (!deps.canWrite || !items.includes(it)) return;
    if (phase === 'start') {
      // A press: the drag begins before any measurement can rotate the corners.
      if (!it.drag) beginDrag(it);
      return;
    }
    if (phase === 'cancel') {
      void settle(cancelDrag(it));
      return;
    }
    if (phase === 'end') {
      void finishAdjust(it);
      return;
    }
    if (!it.drag) beginDrag(it);
    it.corners[index] = bgToMap(it.geo ?? geoOf(it), bg);
    deps.requestRender();
    notifyChanged();
  }

  /** Changes the side the first grave is on: the row is measured again, as after a corner drag. */
  function setFirstGrave(it, side) {
    if (!deps.canWrite || !items.includes(it)) return;
    it.firstGrave = side;
    refreshDuplicates();
    renderPanel();
    void settle(remeasure(it));
  }

  function closeZoom() {
    if (!zoom) return;
    zoom.destroy();
    zoom.node.remove();
    zoom = null;
  }

  /**
   * A label is taken when the section already has a row with that label, or with the row number
   * the label starts with (the number allocateLineNumber gives a new row). Two suggestions with
   * the same label and section also take it from each other.
   */
  function labelTaken(it) {
    const label = String(it.label ?? '').trim();
    if (!label || !it.section) return false;
    const doc = deps.doc();
    const wanted = /^([1-9]\d*)/.exec(label)?.[1] ?? null;
    if (doc) {
      for (const node of walkElements(doc.documentElement)) {
        if (node.getAttribute('data-kind') !== 'line') continue;
        if (node.getAttribute('data-section') !== it.section) continue;
        if (node.getAttribute('data-line-label') === label) return true;
        if (wanted && node.getAttribute('data-line') === wanted) return true;
      }
    }
    return items.some(
      (other) =>
        other !== it && other.section === it.section && String(other.label ?? '').trim() === label,
    );
  }

  function rowOf(it) {
    return {
      section: it.section,
      label: it.label || null,
      corners: it.corners,
      graveCount: it.count,
      widths: it.widths,
      startKnown: it.startKnown,
      ends: it.ends,
      endsManual: it.endsManual,
    };
  }

  /** Removes the item from the list when its row is already on the map, and says so. */
  function stillFree(it) {
    // A row accepted from this one's duplicate group is not a clash: keeping both is allowed.
    const own = [...(it.dup?.likely ?? []), ...(it.dup?.possible ?? [])]
      .filter((o) => acceptedOwn.has(o))
      .map((o) => acceptedOwn.get(o));
    if (!overlapsExistingRow(deps.doc(), it.corners, own)) return true;
    items = items.filter((x) => x !== it);
    onMapCount += 1;
    return false;
  }

  /**
   * Before anything is accepted, the background must still be the one the run was made for, and
   * its position must be the one the items were read at. Otherwise nothing is accepted: the
   * results are read again, or the list is cleared with a message.
   */
  function stillSameBackground(list) {
    const target = bgTarget();
    if (!target || !sourceMatches(run, target.item)) {
      items = [];
      selectedId = null;
      view = 'area';
      setMessage(t('aiPickSameBackground'));
      return false;
    }
    const geo = geoOf(target.item);
    if (list.some((it) => !sameGeo(it.geo, geo))) {
      setMessage(t('aiRecomputing'));
      void loadResults(run);
      return false;
    }
    return true;
  }

  /** Rejects a suggestion: it leaves the list, and the decision is kept with the run. */
  function rejectItem(it) {
    discardItem(it);
    saveDecisions({ [it.id]: 'rejected' });
    if (handleDrag?.id === it.id) handleDrag = null;
    items = items.filter((x) => x !== it);
    if (selectedId === it.id) selectedId = null;
    refreshDuplicates();
    refreshReasons();
    renderPanel();
  }

  function accept(it) {
    if (!deps.canWrite || !canAccept(it)) return;
    if (!it.section) return setMessage(t('aiNeedSection'));
    if (!stillSameBackground([it])) return;
    if (!stillFree(it)) {
      selectedId = null;
      refreshDuplicates();
      refreshReasons();
      return setMessage(t('aiOnMapSkipped'));
    }
    deps.commit(createSuggestedRowsCommand(deps.doc(), [rowOf(it)]));
    saveDecisions({ [it.id]: 'accepted' });
    acceptedOwn.set(it, it.corners);
    acceptedItems.push(it);
    items = items.filter((x) => x !== it);
    if (selectedId === it.id) selectedId = null;
    refreshDuplicates();
    for (const other of items) recount(other);
    message = t('aiAccepted', { n: 1 });
    renderPanel();
  }

  function acceptClear() {
    if (!deps.canWrite) return;
    const clear = items.filter(isClear);
    if (!stillSameBackground(clear)) return;
    const free = clear.filter((it) => stillFree(it));
    const skipped = clear.length - free.length;
    if (free.length === 0) {
      refreshDuplicates();
      for (const it of items) recount(it);
      return setMessage(skipped ? t('aiOnMapSkipped') : t('aiNothingToAccept'));
    }
    deps.commit(createSuggestedRowsCommand(deps.doc(), free.map(rowOf)));
    saveDecisions(Object.fromEntries(free.map((it) => [it.id, 'accepted'])));
    for (const it of free) {
      acceptedOwn.set(it, it.corners);
      acceptedItems.push(it);
    }
    items = items.filter((it) => !free.includes(it));
    refreshDuplicates();
    for (const it of items) recount(it);
    message = t('aiAcceptedMany', { n: free.length, skipped });
    renderPanel();
  }

  // ---- overlay and pointer --------------------------------------------------------

  /** Draws the suggestions and the area being drawn. The SVG document is not touched. */
  function drawOverlay(layer, zoom) {
    const z = zoom || 1;
    if (areaGesture?.drag && areaGesture.cur) {
      const r = normalise(areaGesture.start, areaGesture.cur);
      layer.append(
        svgEl('rect', {
          x: r.x0,
          y: r.y0,
          width: r.x1 - r.x0,
          height: r.y1 - r.y0,
          class: 'ai-area-draw',
          'vector-effect': 'non-scaling-stroke',
        }),
      );
    }
    if (view === 'area' && area && open) {
      layer.append(
        svgEl('rect', {
          x: area.x0,
          y: area.y0,
          width: area.x1 - area.x0,
          height: area.y1 - area.y0,
          class: 'ai-area-chosen',
          'vector-effect': 'non-scaling-stroke',
        }),
      );
    }
    if (!open && view !== 'results') return;
    for (const it of items) {
      const check = it.reasons.length > 0;
      const selected = it.id === selectedId;
      const group = svgEl('g', { 'data-ai-id': it.id });
      group.append(
        svgEl('polygon', {
          points: it.corners.map((p) => `${p.x},${p.y}`).join(' '),
          class: `ai-suggestion${check ? ' is-check' : ''}${selected ? ' is-selected' : ''}`,
          'data-ai-id': it.id,
          'vector-effect': 'non-scaling-stroke',
          'stroke-width': String((selected ? 3 : 1.5) / z),
        }),
      );
      const start = mid(it.corners[3], it.corners[0]);
      group.append(
        svgEl('circle', {
          cx: start.x,
          cy: start.y,
          r: String(3.5 / z),
          class: 'ai-first-grave',
          'data-ai-id': it.id,
        }),
      );
      if (check) {
        const c = centre(it.corners);
        const mark = svgEl('text', {
          x: c.x,
          y: c.y,
          class: 'ai-check-text',
          'font-size': String(14 / z),
          'data-ai-id': it.id,
        });
        mark.textContent = '!';
        group.append(mark);
      }
      if (it.adjusting) {
        it.corners.forEach((p, index) => {
          group.append(
            svgEl('circle', {
              cx: p.x,
              cy: p.y,
              r: String(6 / z),
              class: 'ai-handle',
              'data-ai-handle': String(index),
              'data-ai-owner': it.id,
            }),
          );
        });
      }
      layer.append(group);
    }
  }

  function onPointerDown(e, v, target) {
    if (!v) return false;
    if (deps.tool() === 'aiarea') {
      if (deps.canWrite) {
        areaGesture = {
          start: v,
          cur: v,
          sx: e.clientX,
          sy: e.clientY,
          touch: e.pointerType === 'touch',
          drag: false,
        };
      }
      return true;
    }
    const handle = target?.closest?.('[data-ai-handle]');
    if (handle) {
      const owner = handle.getAttribute('data-ai-owner');
      const index = Number(handle.getAttribute('data-ai-handle'));
      const it = items.find((x) => x.id === owner);
      if (it) {
        cancelActiveDrag();
        beginDrag(it);
        handleDrag = { id: owner, index };
      }
      return true;
    }
    const hit = target?.closest?.('[data-ai-id]');
    if (hit) {
      select(hit.getAttribute('data-ai-id'));
      return true;
    }
    return false;
  }

  function onPointerMove(e, v) {
    if (areaGesture) {
      const slop = areaGesture.touch ? DRAG_SLOP_TOUCH : DRAG_SLOP_MOUSE;
      if (
        !areaGesture.drag &&
        Math.hypot(e.clientX - areaGesture.sx, e.clientY - areaGesture.sy) >= slop
      ) {
        areaGesture.drag = true;
      }
      areaGesture.cur = v;
      deps.requestRender();
      return true;
    }
    if (handleDrag) {
      const it = items.find((x) => x.id === handleDrag.id);
      if (it) {
        it.corners[handleDrag.index] = { x: v.x, y: v.y };
        deps.requestRender();
      }
      return true;
    }
    return false;
  }

  function onPointerUp(e, v) {
    if (areaGesture) {
      const g = areaGesture;
      areaGesture = null;
      if (g.drag) {
        const r = normalise(g.start, v ?? g.cur);
        area = r;
        section = null;
        deps.setTool('select');
        message = '';
        open = true;
        view = 'area';
        renderPanel();
      }
      deps.requestRender();
      return true;
    }
    if (handleDrag) {
      const drag = handleDrag;
      handleDrag = null;
      const it = items.find((x) => x.id === drag.id);
      if (it) void finishAdjust(it);
      return true;
    }
    return false;
  }

  function onPointerCancel() {
    if (!areaGesture && !handleDrag) return false;
    areaGesture = null;
    cancelActiveDrag();
    deps.requestRender();
    return true;
  }

  function onToolChange(tool) {
    if (tool !== 'aiarea') areaGesture = null;
    cancelActiveDrag();
  }

  /** Waits for a measurement, then shows the panel again unless the editor was torn down. */
  async function settle(pending) {
    await pending;
    if (!destroyed) renderPanel();
    notifyChanged();
  }

  /** Listeners (the zoomed review) that show an item's corners: told when they may have changed. */
  const changeListeners = new Set();
  function notifyChanged() {
    for (const fn of changeListeners) fn();
  }

  /** Pointer up on a handle: the dragged corners are measured; accept waits for that. */
  async function finishAdjust(it) {
    refreshDuplicates();
    renderPanel();
    await settle(endDrag(it));
  }

  /**
   * Ends every drag in progress as cancelled: the corners from before the drag come back and are
   * measured again, so no item stays locked.
   */
  function cancelActiveDrag() {
    handleDrag = null;
    for (const it of items) {
      if (it.drag) void settle(cancelDrag(it));
    }
  }

  function destroy() {
    destroyed = true;
    closeZoom();
    stopPolling();
    document.removeEventListener('visibilitychange', onVisibilityChange);
    handleDrag = null;
    for (const it of items) discardItem(it);
    items = [];
    panel.remove();
    button.remove();
  }

  return {
    button,
    refresh,
    drawOverlay,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onToolChange,
    isReviewing: () => open && view === 'results',
    destroy,
  };
}

/** The first-grave sides that fit the row's direction, as startAtFirstGrave requires. */
function startSidesOf(it) {
  const corners = it.corners ?? [];
  if (corners.length !== 4) return ['left', 'top', 'right', 'bottom'];
  // The ends are the chosen edges: the long sides are the other parity (start edge 3 or 1: edge 0).
  const pair = it.ends ? (it.ends.start + 1) % 2 : alongPairOf(corners, it.angle ?? 0);
  const a = corners[pair];
  const b = corners[(pair + 1) % 4];
  const flat = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
  return flat ? ['left', 'right'] : ['top', 'bottom'];
}

function svgEl(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  return node;
}

function mid(p, q) {
  return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
}

function centre(points) {
  return {
    x: points.reduce((s, p) => s + p.x, 0) / points.length,
    y: points.reduce((s, p) => s + p.y, 0) / points.length,
  };
}

function normalise(a, b) {
  return {
    x0: Math.min(a.x, b.x),
    y0: Math.min(a.y, b.y),
    x1: Math.max(a.x, b.x),
    y1: Math.max(a.y, b.y),
  };
}

function fmt(n) {
  return Number(n ?? 0).toFixed(2);
}

/** The text for a failed run's error code. Unknown codes read as `unavailable`. */
function runErrorText(code) {
  return t(`aiErrorCode_${RUN_ERROR_CODES.includes(code) ? code : 'unavailable'}`);
}

/** The message for a failed API call. Only the code, never the server's text. */
function errorText(err) {
  if (err instanceof ApiError) {
    if (err.status === 503) return t('aiNotSetUp');
    if (err.status === 403) return t('aiNotEnabled');
    if (err.status === 422) return t(`aiNotAllowed_${err.details?.reason ?? 'run_limit'}`);
    if (err.status === 404) return t('aiRunGone');
    if (err.status === 400) return t('aiBadRequest');
    if (err.status === 409) return t('aiAgentNotRunning');
    if (err.status === 413) return t('aiTooLarge');
  }
  return t('aiServerError');
}

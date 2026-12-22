/**
 * AI row suggestions in the editor: the toolbar button, the panel (area, estimate, run and the
 * review list) and the dashed overlay. The server reads the map image; this module makes each
 * rectangle exact in the browser, counts the graves with the existing divider detection and
 * keeps every suggestion out of the SVG document until someone accepts it.
 */

import { api, ApiError } from '../api.js';
import { t } from '../../shared/i18n/index.js';
import { walkElements } from '../../../shared/svg/xml.js';
import { pointInPolygon } from '../../../shared/svg/geometry.js';
import { findRowCorners } from '../core/cornerFinder.js';
import { estimateGraveCount, fitGraveRow } from '../core/graveRectDetect.js';
import { gravesWidthsFromLines } from '../core/graveWidths.js';
import { getPoints } from '../core/editOps.js';
import { sectionAt } from '../core/lineOps.js';
import {
  createSuggestedRowsCommand,
  keepFewerReasons,
  overlapsExistingRow,
  reviewSuggestion,
  roughQuad,
  startAtFirstGrave,
} from '../core/aiSuggestions.js';

const POLL_MS = 2000;
const POLL_MAX_MS = 10000;
/** Longest half-side of a corner-finder patch, in background pixels. Longer rows fall back to the rough box. */
const MAX_PATCH_HALF_BG_PX = 900;
/** The server's minimum side for an area, in background pixels. */
const MIN_AREA_BG_PX = 100;
const DRAG_SLOP_MOUSE = 6;
const DRAG_SLOP_TOUCH = 12;
const SVG_NS = 'http://www.w3.org/2000/svg';

/** @param {string} tag @param {Record<string, any>} [attrs] @param {any[]} [children] */
function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') node.textContent = String(v);
    else if (k === 'on' && typeof v === 'object') {
      for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
    } else if (k === 'value') node.value = String(v);
    else if (k === 'checked') node.checked = Boolean(v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

const bounds = (points) => ({
  x0: Math.min(...points.map((p) => p.x)),
  y0: Math.min(...points.map((p) => p.y)),
  x1: Math.max(...points.map((p) => p.x)),
  y1: Math.max(...points.map((p) => p.y)),
});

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
 *   samplePatchAsync: (v: {x:number,y:number}, half: number) => Promise<any>,
 *   rowCandidates: (points: {x:number,y:number}[]) => Promise<any>,
 *   commit: (command: any) => void,
 *   requestRender: () => void,
 *   zoom: () => number,
 *   touch: () => boolean,
 * }} deps
 */
export function createAiMapping(deps) {
  const mapBase = deps.base;
  const storageKey = `sigma-ai-run:${mapBase}`;
  const apiBase = `${mapBase}ai-mapping`;

  const button = h('button', {
    type: 'button',
    'data-tool': 'ai-mapping',
    text: t('aiMapButton'),
    hidden: true,
    onclick: () => openPanel(),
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
  let run = null;
  /** Background item the run was made for, to notice that it was moved or removed. */
  let runBg = null;
  let items = [];
  let selectedId = null;
  let message = '';
  let pollTimer = null;
  let pollDelay = POLL_MS;
  let destroyed = false;
  let areaGesture = null;
  let handleDrag = null;
  let onMapCount = 0;
  let processing = { done: 0, total: 0 };

  const bgTarget = () => deps.activeTarget();

  function sourceOf(item) {
    return item.tileset ? { kind: 'tileset', id: item.tileset } : { kind: 'asset', id: item.asset };
  }

  /** Map rectangle -> background pixels of the active item, whole pixels inside the image. */
  function bgRect(rect, target) {
    const { item, dims } = target;
    const s = item.scale || 1;
    const x0 = Math.max(0, Math.floor((rect.x0 - item.dx) / s));
    const y0 = Math.max(0, Math.floor((rect.y0 - item.dy) / s));
    const x1 = Math.min(dims.w, Math.ceil((rect.x1 - item.dx) / s));
    const y1 = Math.min(dims.h, Math.ceil((rect.y1 - item.dy) / s));
    return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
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

  function sameBackground(target) {
    if (!runBg) return true;
    if (!target) return false;
    const { item } = target;
    return (
      item.id === runBg.id &&
      (item.dx ?? 0) === runBg.dx &&
      (item.dy ?? 0) === runBg.dy &&
      (item.scale || 1) === runBg.scale
    );
  }

  function stopPolling() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  }

  function schedulePoll(delay = pollDelay) {
    stopPolling();
    if (destroyed) return;
    pollTimer = setTimeout(() => void pollRun(), delay);
  }

  function rememberRun(id) {
    try {
      if (id) sessionStorage.setItem(storageKey, id);
      else sessionStorage.removeItem(storageKey);
    } catch {
      // Private mode or storage off: the run can still be found through active_run_id.
    }
  }

  function rememberedRun() {
    try {
      return sessionStorage.getItem(storageKey);
    } catch {
      return null;
    }
  }

  // ---- availability ---------------------------------------------------------------

  async function refresh() {
    if (!deps.canWrite || destroyed) return;
    try {
      const res = await api(apiBase, { signal: deps.signal });
      available = Boolean(res.available);
      enabled = Boolean(res.enabled);
      button.hidden = !(available && enabled);
      if (res.active_run_id && (!run || run.id !== res.active_run_id)) {
        run = { id: res.active_run_id, status: 'running', crops_done: 0, crops_total: 0 };
        rememberRun(run.id);
        runBg = null;
        view = 'running';
        open = true;
        renderPanel();
        schedulePoll(POLL_MS);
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
    if (!run && items.length === 0 && rememberedRun()) view = 'area';
    if (run && run.status === 'running') view = 'running';
    else if (items.length > 0) view = 'results';
    renderPanel();
  }

  function closePanel() {
    open = false;
    renderPanel();
  }

  function setMessage(text) {
    message = text;
    renderPanel();
  }

  function renderPanel() {
    panel.hidden = !open;
    panel.dataset.view = view;
    if (!open) return;
    const body = [
      h('div', { class: 'ai-panel-head' }, [
        h('h2', { text: t('aiTitle') }),
        h('button', {
          type: 'button',
          class: 'ai-close',
          'aria-label': t('aiClose'),
          title: t('aiClose'),
          text: '×',
          onclick: closePanel,
        }),
      ]),
    ];
    if (view === 'area') body.push(...areaView());
    else if (view === 'estimate') body.push(...estimateView());
    else if (view === 'running') body.push(...runningView());
    else if (view === 'processing') body.push(...processingView());
    else body.push(...resultsView());
    if (message) body.push(h('p', { class: 'ai-message', role: 'status', text: message }));
    panel.replaceChildren(...body);
    deps.requestRender();
  }

  function areaView() {
    const target = bgTarget();
    const sections = sectionList();
    const select = h(
      'select',
      {
        id: 'ai-section',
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
        text: t('aiDrawArea'),
        onclick: () => {
          section = null;
          area = null;
          deps.setTool('aiarea');
          message = t('aiDrawAreaHint');
          renderPanel();
        },
      }),
      area
        ? h('p', { class: 'ai-area-note', text: t('aiAreaChosen') })
        : h('p', { class: 'ai-area-note', text: t('aiAreaNone') }),
    ];
    if (!target) out.push(h('p', { class: 'ai-message', text: t('aiNoBackground') }));
    out.push(
      h('button', {
        type: 'button',
        class: 'ai-primary',
        text: t('aiEstimate'),
        disabled: !area || !target || undefined,
        onclick: () => void estimateArea(),
      }),
    );
    if (rememberedRun() && items.length === 0) {
      out.push(
        h('button', {
          type: 'button',
          text: t('aiLoadPrevious'),
          onclick: () => void loadPrevious(),
        }),
      );
    }
    return out;
  }

  function estimateView() {
    const e = estimate;
    const reasonKey = e.allowed ? null : `aiNotAllowed_${e.reason}`;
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
          text: t('aiStart'),
          disabled: !e.allowed || undefined,
          onclick: () => void startRun(),
        }),
        h('button', {
          type: 'button',
          text: t('aiCancelEstimate'),
          onclick: () => {
            estimate = null;
            view = 'area';
            message = '';
            renderPanel();
          },
        }),
      ]),
    ];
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
        text: t('aiRunCancel'),
        onclick: () => void cancelRun(),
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

  function resultsView() {
    const checkCount = items.filter((it) => it.reasons.length > 0).length;
    const clear = items.filter((it) => it.reasons.length === 0 && it.section).length;
    const sections = sectionList();
    const out = [
      h('p', {
        class: 'ai-summary',
        text: t('aiResultsSummary', {
          n: items.length,
          check: checkCount,
          onMap: onMapCount,
        }),
      }),
    ];
    if (items.length === 0) out.push(h('p', { text: t('aiResultsEmpty') }));
    out.push(
      h('div', { class: 'ai-actions' }, [
        h('button', {
          type: 'button',
          class: 'ai-primary',
          text: t('aiAcceptClear', { n: clear }),
          disabled: clear === 0 || !deps.canWrite || undefined,
          onclick: () => acceptClear(),
        }),
        h('button', {
          type: 'button',
          text: t('aiNewArea'),
          onclick: () => {
            view = 'area';
            message = '';
            renderPanel();
          },
        }),
      ]),
    );
    const list = h(
      'ol',
      { class: 'ai-list', 'aria-label': t('aiListLabel') },
      items.map((it, index) => itemView(it, index, sections)),
    );
    out.push(list);
    return out;
  }

  function itemView(it, index, sections) {
    const selected = it.id === selectedId;
    const reasons = it.reasons.map((r) => h('li', { text: t(`aiReason_${r}`) }));
    return h(
      'li',
      {
        class: `ai-item ${it.reasons.length ? 'is-check' : 'is-ok'}${selected ? ' is-selected' : ''}`,
        'data-ai-item': it.id,
        'aria-current': selected ? 'true' : undefined,
        on: { click: () => select(it.id) },
      },
      [
        h('div', { class: 'ai-item-title' }, [
          h('strong', { text: t('aiRowTitle', { n: it.label || String(index + 1) }) }),
          it.reasons.length
            ? h('span', { class: 'ai-check-mark', text: `! ${t('aiCheckBadge')}` })
            : h('span', { class: 'ai-ok-mark', text: t('aiOkBadge') }),
        ]),
        h('label', { class: 'ai-field' }, [
          h('span', { text: t('aiCountLabel') }),
          h('input', {
            type: 'number',
            min: '1',
            max: '200',
            inputmode: 'numeric',
            value: it.count ?? '',
            on: {
              change: (e) => {
                const n = Number(e.target.value);
                it.userCount = Number.isInteger(n) && n >= 1 && n <= 200 ? n : null;
                recount(it);
                renderPanel();
              },
            },
          }),
        ]),
        h('label', { class: 'ai-field' }, [
          h('span', { text: t('aiSectionLabel') }),
          h(
            'select',
            {
              on: {
                change: (e) => {
                  it.section = e.target.value || null;
                  recount(it);
                  renderPanel();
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
        reasons.length ? h('ul', { class: 'ai-reasons' }, reasons) : null,
        h('div', { class: 'ai-actions' }, [
          h('button', {
            type: 'button',
            class: 'ai-primary',
            text: t('aiAccept'),
            disabled: !deps.canWrite || undefined,
            on: {
              click: (e) => {
                e.stopPropagation();
                accept(it);
              },
            },
          }),
          h('button', {
            type: 'button',
            text: it.adjusting ? t('aiAdjustDone') : t('aiAdjust'),
            'aria-pressed': String(Boolean(it.adjusting)),
            on: {
              click: (e) => {
                e.stopPropagation();
                it.adjusting = !it.adjusting;
                selectedId = it.id;
                renderPanel();
              },
            },
          }),
          h('button', {
            type: 'button',
            text: t('aiReject'),
            on: {
              click: (e) => {
                e.stopPropagation();
                items = items.filter((x) => x !== it);
                if (selectedId === it.id) selectedId = null;
                renderPanel();
              },
            },
          }),
        ]),
      ],
    );
  }

  function select(id) {
    selectedId = id;
    renderPanel();
    const node = panel.querySelector(`[data-ai-item="${CSS.escape(String(id))}"]`);
    node?.scrollIntoView?.({ block: 'nearest' });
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
    try {
      const res = await api(`${apiBase}/runs`, {
        method: 'POST',
        body: {
          source: sourceOf(current.target.item),
          rect: current.rect,
          confirmed_usd: estimate.estimated_usd,
        },
        signal: deps.signal,
      });
      run = res.run;
      runBg = bgSnapshot(current.target.item);
      rememberRun(run.id);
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
        if (!run || run.status !== 'running') {
          view = 'area';
          estimate = null;
          setMessage(t('aiEstimateChanged'));
        }
        return;
      }
      setMessage(errorText(err));
    }
  }

  function bgSnapshot(item) {
    return {
      id: item.id ?? item.asset ?? item.tileset,
      dx: item.dx ?? 0,
      dy: item.dy ?? 0,
      scale: item.scale || 1,
    };
  }

  async function cancelRun() {
    if (!run) return;
    try {
      const res = await api(`${apiBase}/runs/${encodeURIComponent(run.id)}/cancel`, {
        method: 'POST',
        signal: deps.signal,
      });
      run = res.run ?? { ...run, status: 'cancelled' };
    } catch (err) {
      setMessage(errorText(err));
      return;
    }
    schedulePoll(0);
  }

  async function pollRun() {
    if (!run || destroyed) return;
    try {
      const res = await api(`${apiBase}/runs/${encodeURIComponent(run.id)}`, {
        signal: deps.signal,
      });
      run = res.run;
      pollDelay = POLL_MS;
      if (run.status === 'running') {
        if (!sameBackground(bgTarget())) {
          await stopForBackgroundChange();
          return;
        }
        renderPanel();
        schedulePoll(POLL_MS);
        return;
      }
      stopPolling();
      rememberRun(run.id);
      if (run.status === 'failed') {
        view = 'area';
        rememberRun(null);
        setMessage(t('aiRunFailed', { code: t(`aiErrorCode_${run.error_code ?? 'unavailable'}`) }));
        return;
      }
      await loadResults(run);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      pollDelay = Math.min(POLL_MAX_MS, pollDelay * 2);
      schedulePoll(pollDelay);
    }
  }

  async function stopForBackgroundChange() {
    stopPolling();
    view = 'area';
    setMessage(t('aiBgChanged'));
    if (run) {
      // The server keeps its run; the suggestions of it are not shown for another image.
      run = null;
      rememberRun(null);
    }
  }

  async function loadPrevious() {
    const id = rememberedRun();
    if (!id) return;
    try {
      const res = await api(`${apiBase}/runs/${encodeURIComponent(id)}`, { signal: deps.signal });
      run = res.run;
      if (run.status === 'running') {
        view = 'running';
        renderPanel();
        schedulePoll(POLL_MS);
        return;
      }
      await loadResults(run);
    } catch (err) {
      rememberRun(null);
      setMessage(errorText(err));
    }
  }

  // ---- results ----------------------------------------------------------------------

  /** Reads each suggestion in the browser, one at a time, so the page stays usable. */
  async function loadResults(finished) {
    const target = bgTarget();
    if (!target || !sameBackground(target)) {
      await stopForBackgroundChange();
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
      if (!sameBackground(current)) {
        await stopForBackgroundChange();
        return;
      }
      const item = await analyse(list[i], current.item, chosen);
      if (item === 'onMap') onMapCount += 1;
      else if (item) out.push(item);
      processing = { done: i + 1, total: list.length };
      renderPanel();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    items = keepFewerReasons(out);
    selectedId = null;
    view = 'results';
    message = finished.status === 'cancelled' ? t('aiRunCancelledNote') : '';
    if (finished.status === 'stopped') message = t('aiRunStoppedNote');
    renderPanel();
  }

  /**
   * One server suggestion as a review item: exact corners from the corner finder (or the rough
   * box), start from the first grave, the divider count, and the reasons to check it.
   * Returns null when it falls outside the chosen section, or 'onMap' when it is already a row.
   */
  async function analyse(s, item, chosen) {
    const scale = item.scale || 1;
    const rectMap = {
      x0: item.dx + s.rect.x0 * scale,
      y0: item.dy + s.rect.y0 * scale,
      x1: item.dx + s.rect.x1 * scale,
      y1: item.dy + s.rect.y1 * scale,
    };
    const angle = Number(s.angle_deg) || 0;
    const rough = roughQuad(rectMap, angle);
    const centre = { x: (rectMap.x0 + rectMap.x1) / 2, y: (rectMap.y0 + rectMap.y1) / 2 };
    if (chosen && !pointInPolygon(centre, chosen.points)) {
      return null;
    }
    let corners = rough;
    let confident = false;
    const halfBg = Math.min(
      MAX_PATCH_HALF_BG_PX,
      Math.max(rectMap.x1 - rectMap.x0, rectMap.y1 - rectMap.y0) / scale / 2 + 40,
    );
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
      );
      corners = found.corners.map(toMap);
      confident = Boolean(found.confident);
    }
    const oriented = startAtFirstGrave(corners, s.first_grave, angle);
    const doc = deps.doc();
    if (overlapsExistingRow(doc, oriented.corners)) return 'onMap';

    const candidate = {
      id: s.id,
      suggestion: s,
      angle,
      firstGrave: s.first_grave,
      rectMap: bounds(oriented.corners),
      corners: oriented.corners,
      startKnown: oriented.known,
      cornerConfident: confident,
      aiCount: s.graves ?? null,
      userCount: null,
      section: sectionAt(doc, centre) ?? chosen?.label ?? null,
      label: s.label ?? '',
      adjusting: false,
      cands: null,
      outW: 0,
      dividerCount: null,
      count: null,
      widths: [],
      reasons: [],
    };
    await measure(candidate);
    return candidate;
  }

  /** Divider count and widths of the item's corners, then its review. */
  async function measure(it) {
    const rc = await deps.rowCandidates(it.corners);
    if (rc.reason) {
      it.cands = null;
      it.dividerCount = null;
    } else {
      it.cands = rc.cands;
      it.outW = rc.frame.outW;
      it.dividerCount = estimateGraveCount(rc.cands, rc.frame.outW);
    }
    recount(it);
  }

  /** Review reasons and count for an item, from its current state. */
  function recount(it) {
    const review = reviewSuggestion({
      suggestion: {
        ...it.suggestion,
        graves: it.userCount ?? it.aiCount,
        rect: it.rectMap,
      },
      corners: it.corners,
      cornerConfident: it.cornerConfident,
      dividerCount: it.dividerCount,
      labelTaken: labelTaken(it),
      hasSection: Boolean(it.section),
      startKnown: it.startKnown,
    });
    it.count = review.count;
    it.reasons = review.reasons;
    it.widths =
      it.count && it.cands
        ? gravesWidthsFromLines(fitGraveRow(it.cands, it.outW, it.count).lines, it.outW, it.count)
        : [];
  }

  function labelTaken(it) {
    const doc = deps.doc();
    if (!doc || !it.label || !it.section) return false;
    for (const node of walkElements(doc.documentElement)) {
      if (
        node.getAttribute('data-kind') === 'line' &&
        node.getAttribute('data-section') === it.section &&
        node.getAttribute('data-line-label') === it.label
      ) {
        return true;
      }
    }
    return false;
  }

  function rowOf(it) {
    return {
      section: it.section,
      label: it.label || null,
      corners: it.corners,
      graveCount: it.count,
      widths: it.widths,
      startKnown: it.startKnown,
    };
  }

  /** Removes the item from the list when its row is already on the map, and says so. */
  function stillFree(it) {
    if (!overlapsExistingRow(deps.doc(), it.corners)) return true;
    items = items.filter((x) => x !== it);
    onMapCount += 1;
    return false;
  }

  function accept(it) {
    if (!deps.canWrite) return;
    if (!it.section) return setMessage(t('aiNeedSection'));
    if (!stillFree(it)) {
      selectedId = null;
      return setMessage(t('aiOnMapSkipped'));
    }
    deps.commit(createSuggestedRowsCommand(deps.doc(), [rowOf(it)]));
    items = items.filter((x) => x !== it);
    if (selectedId === it.id) selectedId = null;
    message = t('aiAccepted', { n: 1 });
    renderPanel();
  }

  function acceptClear() {
    if (!deps.canWrite) return;
    const clear = items.filter((it) => it.reasons.length === 0 && it.section);
    const free = clear.filter((it) => stillFree(it));
    const skipped = clear.length - free.length;
    if (free.length === 0) {
      return setMessage(skipped ? t('aiOnMapSkipped') : t('aiNothingToAccept'));
    }
    deps.commit(createSuggestedRowsCommand(deps.doc(), free.map(rowOf)));
    items = items.filter((it) => !free.includes(it));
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
          class: `ai-suggestion ${check ? 'is-check' : 'is-ok'}${selected ? ' is-selected' : ''}`,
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
      handleDrag = { id: owner, index };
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
        it.rectMap = bounds(it.corners);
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
    handleDrag = null;
    deps.requestRender();
    return true;
  }

  function onToolChange(tool) {
    if (tool !== 'aiarea') areaGesture = null;
  }

  /** After a drag the orientation and the count are read again. */
  async function finishAdjust(it) {
    const o = startAtFirstGrave(it.corners, it.firstGrave, it.angle);
    it.corners = o.corners;
    it.startKnown = o.known;
    it.cornerConfident = true;
    it.rectMap = bounds(it.corners);
    await measure(it);
    renderPanel();
  }

  function destroy() {
    destroyed = true;
    stopPolling();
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
    destroy,
  };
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

/** The message for a failed API call. Only the code, never the server's text. */
function errorText(err) {
  if (err instanceof ApiError) {
    if (err.status === 503) return t('aiNotSetUp');
    if (err.status === 403) return t('aiNotEnabled');
    if (err.status === 422) return t(`aiNotAllowed_${err.details?.reason ?? 'run_limit'}`);
    if (err.status === 404) return t('aiRunGone');
  }
  return t('aiServerError');
}

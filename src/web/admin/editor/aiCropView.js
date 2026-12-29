/**
 * The zoomed review of an AI run: a full-screen view, separate from the map, that lists the
 * crops the model was given (the queue) and draws, over each crop, the rows the model made
 * there. It reads only; accepting and editing stay in the suggestion list. It works on a phone:
 * the queue scrolls sideways above the picture, and the picture fits the width.
 *
 * Keys stop at this view, so they never reach the map editor behind it.
 */

import { h } from './aiAgentView.js';
import { t } from '../../shared/i18n/index.js';
import { markCropDuplicates } from '../core/aiSuggestions.js';
import { bgToCrop, cropToBg } from './cornerSpace.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** How far, in crop pixels, a row's corner may be from its item's original corner. */
const ROW_MATCH_PX = 6;

/**
 * @param {{
 *   list: () => Promise<{ status: string, stored: boolean, crops: null | {
 *     n: number, x: number, y: number, width: number, height: number,
 *     state: 'rows' | 'none' | 'open' | 'find', found?: number,
 *     rows: { corners: [number, number][], cut_off?: boolean }[] }[] }>,
 *   image: (n: number, signal: AbortSignal) => Promise<Blob | null>,
 *   onClose: () => void,
 * }} deps
 * @returns {{ node: HTMLElement, destroy: () => void }}
 */
export function openCropView(deps) {
  const controller = new AbortController();
  let crops = [];
  let current = -1;
  let imageUrl = null;
  let imageAbort = null;
  let picked = null;
  /** The SVG polygons of the crop on screen, by row index. */
  let polygons = [];
  /** The handle groups of the crop on screen, by row index. */
  let handleGroups = [];

  /**
   * Draws the shown crop's rows from their items' current corners, so a drag, a re-measure or a
   * start change is seen here. A row without an item keeps the corners the server gave.
   */
  function repaintFromItems() {
    const crop = crops[current];
    if (!crop || polygons.length !== crop.rows.length || !review?.cornersBg) return;
    crop.rows.forEach((row, i) => {
      const item = itemForRow(crop, row);
      if (!item) return;
      const pts = review.cornersBg(item).map((b) => bgToCrop(crop, b));
      polygons[i].setAttribute('points', pts.map((p) => `${p.x},${p.y}`).join(' '));
      // Handle k sits on the item's corner k: the same index a drag moves.
      pts.forEach((pt, k) => {
        const dot = handleGroups[i].children[k];
        dot.setAttribute('cx', pt.x);
        dot.setAttribute('cy', pt.y);
      });
    });
    paintGraves(crop);
  }

  /** The grave divisions of the crop on screen. */
  let graveGroup = null;
  /** A corner being dragged in this view: its row, corner and the item it moves. */
  let cornerDrag = null;

  const queue = h('ol', { class: 'ai-zoom-queue', 'aria-label': t('aiZoomQueueLabel') });
  const picture = h('div', { class: 'ai-zoom-picture' });
  const status = h('p', { class: 'ai-zoom-status', 'aria-live': 'polite' });
  const info = h('p', { class: 'ai-zoom-info', 'aria-live': 'polite' });
  // A note that stays for the whole view, unlike the status line that each crop replaces.
  const note = h('p', { class: 'ai-zoom-note' });
  const prev = h('button', {
    type: 'button',
    text: t('aiZoomPrev'),
    on: { click: () => select(current - 1) },
  });
  const next = h('button', {
    type: 'button',
    text: t('aiZoomNext'),
    on: { click: () => select(current + 1) },
  });
  // Decisions on the run's rows (the same as the list's), across all crops.
  const review = deps.review ?? null;
  // Redraw from the items when a drag, a re-measure or a start change moves them.
  const unsubscribe = review?.subscribe ? review.subscribe(() => repaintFromItems()) : null;
  let rowPick = -1;
  /** The row the decision buttons act on: the one the label names. Set only by paintDecide. */
  let shown = null;
  const decideLabel = h('p', { class: 'ai-zoom-decide-label', 'aria-live': 'polite' });
  const prevRow = h('button', {
    type: 'button',
    text: t('aiZoomPrevRow'),
    on: { click: () => pickRow(rowPick - 1) },
  });
  const nextRow = h('button', {
    type: 'button',
    text: t('aiZoomNextRow'),
    on: { click: () => pickRow(rowPick + 1) },
  });
  const acceptRow = h('button', {
    type: 'button',
    class: 'ai-zoom-accept',
    text: t('aiAccept'),
    on: { click: () => decide('accept') },
  });
  const rejectRow = h('button', {
    type: 'button',
    text: t('aiReject'),
    on: { click: () => decide('reject') },
  });
  // The side the first grave is on: the start of the row. It cycles, and the row is measured again.
  const startButton = h('button', {
    type: 'button',
    class: 'ai-zoom-start',
    text: t('aiZoomStartSide', { side: t('aiSide_unknown') }),
    on: { click: () => cycleStart() },
  });
  const decideBox = h('div', { class: 'ai-zoom-decide', hidden: !review }, [
    decideLabel,
    h('div', { class: 'ai-zoom-nav' }, [prevRow, nextRow]),
    h('div', { class: 'ai-zoom-nav' }, [acceptRow, rejectRow]),
    startButton,
  ]);
  // Nothing can be decided until the crops have loaded.
  for (const b of [prevRow, nextRow, acceptRow, rejectRow, startButton]) b.disabled = true;
  const closeButton = h('button', {
    type: 'button',
    class: 'ai-zoom-close',
    text: t('aiZoomClose'),
    on: { click: () => close() },
  });

  const node = h(
    'section',
    {
      class: 'ai-zoom',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': t('aiZoomTitle'),
      on: {
        keydown: (e) => {
          // Keys belong to this view: they must not reach the map editor behind it.
          e.stopPropagation();
          if (e.key === 'Escape') close();
          else if (e.key === 'ArrowRight') select(current + 1);
          else if (e.key === 'ArrowLeft') select(current - 1);
        },
      },
    },
    [
      h('header', { class: 'ai-zoom-head' }, [h('h2', { text: t('aiZoomTitle') }), closeButton]),
      h('p', { class: 'ai-zoom-hint', text: t('aiZoomHint') }),
      queue,
      picture,
      decideBox,
      note,
      status,
      info,
      h('div', { class: 'ai-zoom-nav' }, [prev, next]),
    ],
  );

  function close() {
    cancelCornerDrag();
    unsubscribe?.();
    deps.onClose();
  }

  /** The crop whose area holds the row's centre, or -1 when no crop does. */
  function cropOfItem(it) {
    const c = review?.centre(it);
    if (!c) return -1;
    const inside = (k) => c.x >= k.x && c.x < k.x + k.width && c.y >= k.y && c.y < k.y + k.height;
    const hits = crops.map((k, i) => ({ k, i })).filter((x) => inside(x.k));
    const best = hits.find((x) => x.k.state === 'rows') ?? hits.find((x) => x.k.state !== 'find');
    return best ? best.i : -1;
  }

  /** The rows still waiting for a decision, in the order of their crops, then the list's. */
  function waiting() {
    if (!review) return [];
    return review
      .pending()
      .map((it, i) => ({ it, i, c: cropOfItem(it) }))
      .map((x) => ({ ...x, c: x.c === -1 ? Number.MAX_SAFE_INTEGER : x.c }))
      .sort((a, b) => a.c - b.c || a.i - b.i)
      .map((x) => x.it);
  }

  /** The start sides in the order the button cycles through them. */
  const START_SIDES = ['left', 'top', 'right', 'bottom'];

  /** Moves the first grave to the next side of the shown row, then measures it again. */
  function cycleStart() {
    if (!review?.setFirstGrave || !shown) return;
    const cur = review.firstGrave?.(shown) ?? null;
    const sides = review.startSides?.(shown) ?? START_SIDES;
    const idx = sides.indexOf(cur);
    review.setFirstGrave(shown, idx < 0 ? sides[0] : sides[(idx + 1) % sides.length]);
    paintDecide();
  }

  function paintStart(disabled) {
    if (!review) return;
    const cur = !disabled && shown && review.firstGrave ? review.firstGrave(shown) : null;
    const side = START_SIDES.includes(cur) ? cur : 'unknown';
    startButton.textContent = t('aiZoomStartSide', { side: t(`aiSide_${side}`) });
    startButton.disabled = disabled || !review.setFirstGrave || !review.canEdit?.();
  }

  function paintDecide() {
    if (!review) return;
    const list = waiting();
    const loaded = crops.length > 0;
    const disabled = !loaded || list.length === 0;
    for (const b of [prevRow, nextRow, acceptRow, rejectRow]) b.disabled = disabled;
    if (disabled) {
      shown = null;
      rowPick = -1;
      picked = null;
      paintPicked();
      decideLabel.textContent = loaded ? t('aiZoomNoneLeft') : '';
      paintStart(true);
      // A button disabled while it had the focus would drop it: the focus moves to Close.
      if (loaded && [prevRow, nextRow, acceptRow, rejectRow].includes(document.activeElement)) {
        closeButton.focus();
      }
      return;
    }
    rowPick = Math.min(Math.max(rowPick, 0), list.length - 1);
    shown = list[rowPick];
    paintStart(false);
    paintPicked();
    const c = cropOfItem(shown);
    decideLabel.textContent = t('aiZoomDecideLeft', {
      n: list.length,
      i: rowPick + 1,
      label: String(shown.label ?? '').trim() || '—',
      crop: c === -1 ? '—' : c + 1,
    });
    // Accept and reject act only on a row in the crop on screen; Previous and Next still work.
    // A row whose centre is in this crop, or which is drawn in it (an overlap can show it in two crops).
    const inCrop = (c !== -1 && c === current) || itemInCrop(current, shown);
    acceptRow.disabled = !inCrop;
    rejectRow.disabled = !inCrop;
  }

  /** Whether the item is one of the rows drawn in crop i (an overlap can show a row in two crops). */
  function itemInCrop(i, it) {
    const crop = crops[i];
    return Boolean(crop && crop.rows.some((row) => itemForRow(crop, row) === it));
  }

  /**
   * Highlights the row the decision buttons act on, and draws its handles and grave lines; the other
   * rows get no handles. Called whenever the shown row changes or a decision is made.
   */
  function paintPicked() {
    const crop = crops[current];
    const i = crop && shown ? crop.rows.findIndex((row) => itemForRow(crop, row) === shown) : -1;
    picked = i === -1 ? null : i;
    if (polygons.length) paintRows();
  }

  /** Moves to the row at position i (wrapping) and shows the crop it is in. */
  function pickRow(i) {
    const list = waiting();
    if (list.length === 0) return paintDecide();
    rowPick = ((i % list.length) + list.length) % list.length;
    const c = cropOfItem(list[rowPick]);
    if (c !== -1 && c !== current) select(c, true);
    paintDecide();
  }

  /** Accepts or rejects the row shown, through the list's own functions; the next row takes its place. */
  function decide(kind) {
    const it = shown;
    if (!it) return;
    info.textContent = '';
    if (kind === 'accept') {
      if (!review.canAccept(it)) return say(t('aiZoomCannotAccept'));
      review.accept(it);
    } else {
      review.reject(it);
    }
    // The next waiting row takes this one's place, and its crop is shown.
    pickRow(rowPick);
  }

  /** Shows a message in this view, where the panel behind it cannot be seen. */
  function say(text) {
    info.textContent = text;
  }

  function stateText(crop) {
    if (crop.state === 'find') return t('aiZoomFindState', { n: crop.found ?? 0 });
    if (crop.state === 'rows') return t('aiZoomRowsState', { n: crop.rows.length });
    if (crop.state === 'none') return t('aiZoomNone');
    return t('aiZoomOpen');
  }

  /** Builds the queue once. Later changes only update its buttons, so focus stays where it is. */
  function buildQueue() {
    const buttons = crops.map((_crop, i) =>
      h('button', { type: 'button', class: 'ai-zoom-crop', on: { click: () => select(i) } }),
    );
    // Each button sits in its own list item; an ol holds only li elements.
    queue.replaceChildren(...buttons.map((button) => h('li', {}, [button])));
    paintQueue();
  }

  function paintQueue() {
    const buttons = queue.querySelectorAll('button');
    crops.forEach((crop, i) => {
      const button = buttons[i];
      if (!button) return;
      button.textContent = `${t('aiZoomCropName', { n: i + 1 })} · ${stateText(crop)}`;
      button.className = `ai-zoom-crop ai-zoom-${crop.state}`;
      if (i === current) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    });
  }

  /** Draws the crop's rows over the picture. Each row is one quadrilateral in crop pixels. */
  function drawRows(crop) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${crop.width} ${crop.height}`);
    svg.setAttribute('class', 'ai-zoom-overlay');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    polygons = crop.rows.map((row, index) => {
      const polygon = document.createElementNS(SVG_NS, 'polygon');
      polygon.setAttribute('points', row.corners.map(([x, y]) => `${x},${y}`).join(' '));
      polygon.setAttribute('tabindex', '0');
      polygon.setAttribute('role', 'button');
      polygon.setAttribute('aria-label', t('aiZoomRowPicked', { n: index + 1 }));
      const pick = () => {
        picked = index;
        paintRows();
        // Accept, reject and the start act on the row the decision label names: the picked one.
        const clicked = itemForRow(crop, crop.rows[index]);
        const at = clicked ? waiting().indexOf(clicked) : -1;
        if (at >= 0) {
          rowPick = at;
          paintDecide();
        } else {
          // A decided or unmatched row: the highlight and handles stay on the row the label names.
          paintPicked();
        }
        const dup = crop.rows[index].dup;
        const others = dup
          ? dup.with
              .filter((o) => o.level === dup.level)
              .map((o) => o.crop)
              .join(', ')
          : '';
        info.textContent = [
          t('aiZoomRowPicked', { n: index + 1 }),
          dup
            ? t(dup.level === 'likely' ? 'aiZoomDupLikely' : 'aiZoomDupPossible', { list: others })
            : '',
        ]
          .filter(Boolean)
          .join(' · ');
      };
      polygon.addEventListener('click', pick);
      polygon.dataset.dup = row.dup?.level ?? '';
      // A row that reaches the image's edge was cut here; its other part is in a neighbouring image.
      // The model said it was cut at this image's edge (cut_off), which is exact at any scale.
      polygon.dataset.cut = row.cut_off ? '1' : '';
      if (row.cut_off) polygon.setAttribute('aria-description', t('aiZoomRowCut'));
      polygon.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          pick();
        }
      });
      svg.append(polygon);
      return polygon;
    });
    handleGroups = crop.rows.map((row, index) => {
      const group = document.createElementNS(SVG_NS, 'g');
      group.setAttribute('class', 'ai-zoom-handles');
      group.dataset.row = String(index);
      row.corners.forEach(([x, y], corner) => {
        const dot = document.createElementNS(SVG_NS, 'circle');
        dot.setAttribute('cx', x);
        dot.setAttribute('cy', y);
        dot.setAttribute('r', String(handleRadius(crop)));
        dot.setAttribute('class', 'ai-zoom-handle');
        dot.dataset.corner = String(corner);
        dot.setAttribute('aria-label', t('aiZoomCornerHandle', { n: corner + 1 }));
        dot.addEventListener('pointerdown', (e) => startCornerDrag(e, svg, crop, index, corner));
        dot.addEventListener('pointermove', (e) => moveCornerDrag(e, svg, crop));
        dot.addEventListener('pointerup', (e) => endCornerDrag(e, crop, 'end'));
        dot.addEventListener('pointercancel', (e) => endCornerDrag(e, crop, 'cancel'));
        dot.addEventListener('lostpointercapture', (e) => endCornerDrag(e, crop, 'cancel'));
        group.append(dot);
      });
      svg.append(group);
      return group;
    });
    graveGroup = document.createElementNS(SVG_NS, 'g');
    graveGroup.setAttribute('class', 'ai-zoom-graves');
    svg.append(graveGroup);
    paintRows();
    paintGraves(crop);
    return svg;
  }

  /** The grave divisions of the picked row, drawn in crop pixels. Nothing is drawn without an item. */
  function paintGraves(crop) {
    if (!graveGroup) return;
    graveGroup.replaceChildren();
    const row = crop?.rows?.[picked];
    if (!row || !review?.graveLines) return;
    const item = itemForRow(crop, row);
    if (!item) return;
    for (const { a, b } of review.graveLines(item)) {
      const p = bgToCrop(crop, a);
      const q = bgToCrop(crop, b);
      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', String(p.x));
      line.setAttribute('y1', String(p.y));
      line.setAttribute('x2', String(q.x));
      line.setAttribute('y2', String(q.y));
      line.setAttribute('class', 'ai-zoom-grave-line');
      graveGroup.append(line);
    }
  }

  /** A handle is big enough to touch: about 14 screen pixels, whatever the crop's size. */
  function handleRadius(crop) {
    return Math.max(12, Math.round(Math.max(crop.width, crop.height) / 40));
  }

  /**
   * The item this row is. A row belongs to an item only when the item's original corners (before
   * any drag) are its corners in this crop, each within ROW_MATCH_PX of a row corner. A neighbour
   * row, or a row whose item is gone, never matches.
   */
  function itemForRow(crop, row) {
    if (!review?.moveCorner || !review.pending || !review.originBg) return null;
    let best = null;
    let bestD = Infinity;
    for (const it of review.pending()) {
      const origin = review.originBg(it).map((p) => bgToCrop(crop, p));
      if (origin.length !== row.corners.length) continue;
      let sum = 0;
      let ok = true;
      for (const [x, y] of row.corners) {
        const d = Math.min(...origin.map((p) => Math.hypot(p.x - x, p.y - y)));
        if (d > ROW_MATCH_PX) {
          ok = false;
          break;
        }
        sum += d;
      }
      if (ok && sum < bestD) {
        bestD = sum;
        best = it;
      }
    }
    return best;
  }

  /** The crop-pixel position of a pointer over the svg, through its screen transform. */
  function pointIn(svg, e) {
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const m = svg.getScreenCTM();
    if (!m) return null;
    const q = pt.matrixTransform(m.inverse());
    return { x: q.x, y: q.y };
  }

  function startCornerDrag(e, svg, crop, index, corner) {
    if (!review?.canEdit?.()) return;
    const item = itemForRow(crop, crops[current].rows[index]);
    if (!item) {
      say(t('aiZoomCornerNoItem'));
      return;
    }
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    // Handle k is drawn on the item's corner k (repaintFromItems), so the item corner is the handle's index.
    const itemCorner = corner;
    review.moveCorner(item, itemCorner, null, 'start');
    cornerDrag = {
      id: e.pointerId,
      index,
      corner,
      item,
      itemCorner,
      points: crop.rows[index].corners.map(([x, y]) => [x, y]),
    };
  }

  function moveCornerDrag(e, svg, crop) {
    if (!cornerDrag || cornerDrag.id !== e.pointerId) return;
    const p = pointIn(svg, e);
    if (!p) return;
    cornerDrag.points[cornerDrag.corner] = [p.x, p.y];
    // The row is drawn again from the item by the change notice, so the shape follows the item's order.
    review.moveCorner(cornerDrag.item, cornerDrag.itemCorner, cropToBg(crop, p), 'move');
  }

  function endCornerDrag(e, crop, phase) {
    if (!cornerDrag || cornerDrag.id !== e.pointerId) return;
    const drag = cornerDrag;
    cornerDrag = null;
    const [x, y] = drag.points[drag.corner];
    review.moveCorner(drag.item, drag.itemCorner, cropToBg(crop, { x, y }), phase);
  }

  /** Ends a drag in progress as cancelled: the item's corners come back, as with a map handle. */
  function cancelCornerDrag() {
    if (!cornerDrag) return;
    const drag = cornerDrag;
    cornerDrag = null;
    review?.moveCorner?.(drag.item, drag.itemCorner, null, 'cancel');
  }

  /** Marks the picked row in place: no polygon is rebuilt, so focus stays where it is. */
  function paintRows() {
    polygons.forEach((polygon, index) => {
      const dup = polygon.dataset.dup;
      const classes = ['ai-zoom-row'];
      if (polygon.dataset.cut === '1') classes.push('ai-zoom-row-cut');
      if (dup === 'likely') classes.push('ai-zoom-row-dup');
      else if (dup === 'possible') classes.push('ai-zoom-row-maybe');
      if (index === picked) classes.push('ai-zoom-row-picked');
      polygon.setAttribute('class', classes.join(' '));
    });
    if (graveGroup && crops[current]) paintGraves(crops[current]);
    handleGroups.forEach((group, index) => {
      if (index === picked) group.removeAttribute('hidden');
      else group.setAttribute('hidden', '');
    });
  }

  async function select(i, keepPick = false) {
    if (i < 0 || i >= crops.length) return;
    cancelCornerDrag();
    current = i;
    picked = null;
    if (!keepPick) info.textContent = '';
    paintQueue();
    if (review && !keepPick) {
      // Browsing to a crop picks its first waiting row, so a decision acts on what is shown.
      // A row whose centre is elsewhere but which is drawn here (an overlap) counts too.
      let first = waiting().findIndex((it) => cropOfItem(it) === i);
      if (first === -1) first = waiting().findIndex((it) => itemInCrop(i, it));
      if (first !== -1) rowPick = first;
    }
    if (review) paintDecide();
    // The row that had focus is about to be removed: focus moves to this crop's queue button.
    if (picture.contains(document.activeElement)) {
      queue.querySelectorAll('button')[i]?.focus();
    }
    const crop = crops[i];
    // A quick switch drops the picture still loading: its request is aborted, not waited for.
    imageAbort?.abort();
    imageAbort = new AbortController();
    const { signal } = imageAbort;
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = null;
    picture.replaceChildren();
    status.textContent = t('aiZoomLoading');
    try {
      const blob = await deps.image(crop.n, signal);
      if (signal.aborted) return;
      if (!blob) {
        status.textContent = t('aiZoomBlank');
        return;
      }
      imageUrl = URL.createObjectURL(blob);
      const img = h('img', { src: imageUrl, alt: t('aiZoomCropName', { n: i + 1 }) });
      img.addEventListener('error', () => {
        status.textContent = t('aiZoomImageMissing');
      });
      picture.replaceChildren(h('div', { class: 'ai-zoom-frame' }, [img, drawRows(crop)]));
      repaintFromItems();
      status.textContent = '';
    } catch {
      if (signal.aborted) return;
      status.textContent = t('aiZoomImageMissing');
    }
  }

  async function start() {
    try {
      const data = await deps.list();
      if (controller.signal.aborted) return;
      if (!Array.isArray(data.crops) || data.crops.length === 0) {
        status.textContent = t('aiZoomNoList');
        return;
      }
      crops = data.crops;
      markCropDuplicates(crops);
      buildQueue();
      if (!data.stored) {
        // A server run made before per-crop rows were kept: its images show, but no shapes.
        note.textContent = t('aiZoomNotStored');
      }
      // Start at the first crop that has rows, so the review opens on something to check.
      const first = crops.findIndex((c) => c.state === 'rows');
      await select(first === -1 ? 0 : first);
      if (controller.signal.aborted) return;
      if (review) {
        const k = waiting().findIndex((it) => cropOfItem(it) !== -1);
        pickRow(Math.max(k, 0));
      }
    } catch {
      if (!controller.signal.aborted) status.textContent = t('aiZoomLoadFailed');
    }
  }

  function destroy() {
    unsubscribe?.();
    controller.abort();
    imageAbort?.abort();
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = null;
  }

  queueMicrotask(() => {
    closeButton.focus();
    start();
  });

  return { node, destroy, refresh: () => paintDecide(), say };
}

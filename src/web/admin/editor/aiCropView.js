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

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * @param {{
 *   list: () => Promise<{ status: string, stored: boolean, crops: null | {
 *     n: number, x: number, y: number, width: number, height: number,
 *     state: 'rows' | 'none' | 'open', rows: { corners: [number, number][] }[] }[] }>,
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
      note,
      status,
      info,
      h('div', { class: 'ai-zoom-nav' }, [prev, next]),
    ],
  );

  function close() {
    deps.onClose();
  }

  function stateText(crop) {
    if (crop.state === 'rows') return t('aiZoomRowsState', { n: crop.rows.length });
    if (crop.state === 'none') return t('aiZoomNone');
    return t('aiZoomOpen');
  }

  /** Builds the queue once. Later changes only update its buttons, so focus stays where it is. */
  function buildQueue() {
    queue.replaceChildren(
      ...crops.map((_crop, i) => {
        const button = h('button', {
          type: 'button',
          class: 'ai-zoom-crop',
          on: { click: () => select(i) },
        });
        queue.append(h('li', {}, [button]));
        return button;
      }),
    );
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
      polygon.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          pick();
        }
      });
      svg.append(polygon);
      return polygon;
    });
    paintRows();
    return svg;
  }

  /** Marks the picked row in place: no polygon is rebuilt, so focus stays where it is. */
  function paintRows() {
    polygons.forEach((polygon, index) => {
      const dup = polygon.dataset.dup;
      const classes = ['ai-zoom-row'];
      if (dup === 'likely') classes.push('ai-zoom-row-dup');
      else if (dup === 'possible') classes.push('ai-zoom-row-maybe');
      if (index === picked) classes.push('ai-zoom-row-picked');
      polygon.setAttribute('class', classes.join(' '));
    });
  }

  async function select(i) {
    if (i < 0 || i >= crops.length) return;
    current = i;
    picked = null;
    info.textContent = '';
    paintQueue();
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
    } catch {
      if (!controller.signal.aborted) status.textContent = t('aiZoomLoadFailed');
    }
  }

  function destroy() {
    controller.abort();
    imageAbort?.abort();
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = null;
  }

  queueMicrotask(() => {
    closeButton.focus();
    start();
  });

  return { node, destroy };
}

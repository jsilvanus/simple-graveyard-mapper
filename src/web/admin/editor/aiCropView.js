/**
 * The zoomed review of an AI run: a full-screen view, separate from the map, that lists the
 * crops the model was given (the queue) and draws, over each crop, the rows the model made
 * there. It reads only; accepting and editing stay in the suggestion list. It works on a phone:
 * the queue scrolls sideways above the picture, and the picture fits the width.
 */

import { h } from './aiAgentView.js';
import { t } from '../../shared/i18n/index.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * @param {{
 *   list: () => Promise<{ status: string, crops: null | {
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
  let picked = null;
  let imageToken = 0;

  const queue = h('ol', { class: 'ai-zoom-queue', 'aria-label': t('aiZoomQueueLabel') });
  const picture = h('div', { class: 'ai-zoom-picture' });
  const status = h('p', { class: 'ai-zoom-status', 'aria-live': 'polite' });
  const info = h('p', { class: 'ai-zoom-info', 'aria-live': 'polite' });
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

  function drawQueue() {
    queue.replaceChildren(
      ...crops.map((crop, i) =>
        h('li', {}, [
          h('button', {
            type: 'button',
            class: `ai-zoom-crop ai-zoom-${crop.state}`,
            'aria-current': i === current ? 'true' : undefined,
            text: `${t('aiZoomCropName', { n: i + 1 })} · ${stateText(crop)}`,
            on: { click: () => select(i) },
          }),
        ]),
      ),
    );
  }

  /** Draws the crop's rows over the picture. Each row is one quadrilateral in crop pixels. */
  function drawRows(crop) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${crop.width} ${crop.height}`);
    svg.setAttribute('class', 'ai-zoom-rows');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    crop.rows.forEach((row, index) => {
      const polygon = document.createElementNS(SVG_NS, 'polygon');
      polygon.setAttribute('points', row.corners.map(([x, y]) => `${x},${y}`).join(' '));
      polygon.setAttribute(
        'class',
        index === picked ? 'ai-zoom-row ai-zoom-row-picked' : 'ai-zoom-row',
      );
      polygon.setAttribute('tabindex', '0');
      polygon.setAttribute('role', 'button');
      polygon.setAttribute('aria-label', t('aiZoomRowPicked', { n: index + 1 }));
      const pick = () => {
        picked = index;
        info.textContent = t('aiZoomRowPicked', { n: index + 1 });
        drawRows(crop);
      };
      polygon.addEventListener('click', pick);
      polygon.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          pick();
        }
      });
      svg.append(polygon);
    });
    return svg;
  }

  async function select(i) {
    if (i < 0 || i >= crops.length) return;
    current = i;
    picked = null;
    info.textContent = '';
    drawQueue();
    prev.disabled = i === 0;
    next.disabled = i === crops.length - 1;
    const crop = crops[i];
    const token = (imageToken += 1);
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = null;
    picture.replaceChildren();
    status.textContent = t('aiZoomLoading');
    try {
      const blob = await deps.image(crop.n, controller.signal);
      if (token !== imageToken) return;
      if (!blob) {
        status.textContent = t('aiZoomBlank');
        return;
      }
      imageUrl = URL.createObjectURL(blob);
      const img = h('img', { src: imageUrl, alt: t('aiZoomCropName', { n: i + 1 }) });
      const frame = h('div', { class: 'ai-zoom-frame' }, [img, drawRows(crop)]);
      picture.replaceChildren(frame);
      status.textContent = '';
    } catch (err) {
      if (controller.signal.aborted || token !== imageToken) return;
      status.textContent = t('aiZoomImageMissing');
    }
  }

  async function start() {
    try {
      const data = await deps.list();
      if (controller.signal.aborted) return;
      if (!Array.isArray(data.crops)) {
        status.textContent = t('aiZoomNoList');
        return;
      }
      crops = data.crops;
      if (crops.length === 0) {
        status.textContent = t('aiZoomNoList');
        return;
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
    imageToken += 1;
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = null;
  }

  queueMicrotask(() => {
    closeButton.focus();
    start();
  });

  return { node, destroy };
}

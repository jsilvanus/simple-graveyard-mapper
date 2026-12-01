/**
 * Feature popups for the public map (P7b). A click on a drawn feature (an
 * element with data-feature) fetches its public record and shows name,
 * description, link and photos in a modal dialog. Only features the published
 * map draws and that are visible today come back; anything else shows the
 * unavailable message.
 */

import { requestJson } from '../shared/api.js';
import { t } from '../shared/i18n/index.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Makes the features of an SVG clickable.
 *
 * @param {SVGSVGElement} svg the map
 * @param {{ container: Element | ShadowRoot, apiBase: string, tenant: string, graveyard: string }} options
 */
export function attachFeaturePopups(svg, { container, apiBase, tenant, graveyard }) {
  svg.addEventListener('click', (event) => {
    const target = event.target;
    const hit = target instanceof Element ? target.closest('[data-feature]') : null;
    if (!hit) return;
    const id = hit.getAttribute('data-feature');
    if (!UUID.test(id ?? '')) return;
    const url = `${apiBase}/${encodeURIComponent(tenant)}/${encodeURIComponent(graveyard)}/features/${id}`;
    openFeature(container, url, hit.getAttribute('data-name') ?? '');
  });
}

/**
 * Opens the popup for one feature. The record is fetched first: a feature that
 * is hidden, expired, unknown or not on the map gets no popup at all, so a
 * click on it does nothing visible.
 *
 * @param {Element | ShadowRoot} container
 * @param {string} url the public feature endpoint
 * @param {string} fallbackName the name drawn on the map (used when the record has none)
 */
export async function openFeature(container, url, fallbackName) {
  let feature;
  try {
    feature = await requestJson(url);
  } catch {
    return;
  }
  const doc = container.ownerDocument ?? document;
  const dialog = doc.createElement('dialog');
  dialog.className = 'feature-popup';
  const title = doc.createElement('h2');
  title.id = `feature-title-${Math.random().toString(36).slice(2)}`;
  title.textContent = feature.name || fallbackName;
  dialog.setAttribute('aria-labelledby', title.id);
  const body = doc.createElement('div');
  if (feature.description) {
    const p = doc.createElement('p');
    p.textContent = feature.description;
    body.append(p);
  }
  if (feature.url) {
    const link = doc.createElement('a');
    link.href = feature.url;
    link.rel = 'noopener noreferrer';
    link.target = '_blank';
    link.textContent = t('feature.link');
    body.append(link);
  }
  for (const photo of feature.photos ?? []) {
    const figure = doc.createElement('figure');
    const img = doc.createElement('img');
    img.src = new URL(photo.asset.url, url).href;
    img.alt = photo.caption || feature.name;
    img.loading = 'lazy';
    img.width = photo.asset.width;
    img.height = photo.asset.height;
    figure.append(img);
    if (photo.caption) {
      const caption = doc.createElement('figcaption');
      caption.textContent = photo.caption;
      figure.append(caption);
    }
    body.append(figure);
  }
  const close = doc.createElement('button');
  close.type = 'button';
  close.textContent = t('feature.close');
  close.addEventListener('click', () => dialog.close());
  dialog.append(title, body, close);
  dialog.addEventListener('close', () => dialog.remove());
  const host = container.body ?? container;
  host.append(dialog);
  dialog.showModal();
}

import { walkElements } from '../../../shared/svg/xml.js';

export const PREVIEW_DEFAULTS = {
  sections: { color: '#8a8a84', opacity: 0.28 },
  buildings: { color: '#6b5847', opacity: 0.55 },
  roads: { color: '#8b7657', opacity: 0.65 },
  graveLines: { color: '#3b82f6', opacity: 0.4 },
  features: { color: '#4f6f52', opacity: 0.55 },
};

export function previewCategory(element) {
  const explicit = element.getAttribute('data-preview-category');
  if (explicit) return explicit;
  const kind = element.getAttribute('data-kind');
  if (kind === 'section') return 'sections';
  if (kind === 'line' || kind === 'row') return 'graveLines';
  if (kind === 'road' || kind === 'pathway') return 'roads';
  if (kind === 'building') return 'buildings';
  return kind ? `feature:${kind}` : null;
}

export function collectPreviewCategories(doc) {
  const found = new Set();
  for (const element of walkElements(doc.documentElement)) {
    const category = previewCategory(element);
    if (category) found.add(category);
  }
  return [
    ...['sections', 'buildings', 'roads', 'graveLines'].filter((kind) => found.has(kind)),
    ...[...found]
      .filter((kind) => !['sections', 'buildings', 'roads', 'graveLines'].includes(kind))
      .sort(),
  ];
}

export function createPreviewState(categories) {
  return Object.fromEntries(
    categories.map((category) => [
      category,
      {
        visible: true,
        ...(PREVIEW_DEFAULTS[category] ?? PREVIEW_DEFAULTS.features),
      },
    ]),
  );
}

function setImportantStyle(element, property, value) {
  const pattern = new RegExp(`(?:^|;)\\s*${property}\\s*:[^;]*(?=;|$)`, 'gi');
  const existing = (element.getAttribute('style') ?? '').replace(pattern, '').trim();
  const suffix = existing && !existing.endsWith(';') ? ';' : '';
  element.setAttribute(
    'style',
    `${existing}${suffix}${property}:${value}${value ? ' !important' : ''};`,
  );
}

export function applyPreviewPresentation(root, state) {
  for (const element of walkElements(root)) {
    const category = previewCategory(element);
    if (!category || !state[category]) continue;
    const presentation = state[category];
    element.setAttribute('display', presentation.visible ? 'inline' : 'none');
    setImportantStyle(element, 'fill', presentation.color);
    setImportantStyle(element, 'stroke', presentation.color);
    setImportantStyle(element, 'opacity', String(presentation.opacity));
    setImportantStyle(element, 'vector-effect', 'non-scaling-stroke');
  }
}

export function applyPreviewLineStyles(root, sectionStyle, graveStyle) {
  const dashes = { solid: '', dashed: '8 5', dotted: '2 4' };
  for (const element of walkElements(root)) {
    const category = previewCategory(element);
    if (category === 'sections') {
      setImportantStyle(element, 'stroke-dasharray', dashes[sectionStyle]);
    } else if (category === 'graveLines') {
      setImportantStyle(element, 'stroke-dasharray', dashes[graveStyle]);
    }
  }
}

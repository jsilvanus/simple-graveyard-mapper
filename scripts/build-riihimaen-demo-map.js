#!/usr/bin/env node
/**
 * Converts the Riihimäen hautausmaa vector file (Juha's hautausmaa-kartta
 * project, `hautausmaa-kartta-v1-vectors.svg`) into a Sigma schema 1 map.
 *
 * Mapping (Juha's labels and ids are kept, nothing is renamed):
 * - `.osastot` shapes with `data-osasto` (or the typo `data-osastot`) become
 *   sections, `id="s-<label>"`, as the legacy import does.
 * - `A-H` (huoltorakennus) and `A-K` (kappeli) become buildings.
 * - `A-P` (parkkipaikka) becomes an area.
 * - `A-E` and `A-Kol` (tie) become paths.
 *
 * The background image is 2551 x 1654 at the origin of the vector coordinate
 * space, so the viewBox is the image size. Background placement is added later
 * by the demo seed, when the image is uploaded as an asset.
 *
 * Usage: node scripts/build-riihimaen-demo-map.js [source.svg] [out.svg]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parse, sanitize, validate } from '../src/shared/svg/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const demoDir = join(here, '..', 'demo', 'riihimaen-hautausmaa');
const source = process.argv[2] ?? join(demoDir, 'hautausmaa-kartta-v1-vectors.svg');
const target = process.argv[3] ?? join(demoDir, 'map.svg');

const IMAGE_WIDTH = 2551;
const IMAGE_HEIGHT = 1654;

const FEATURE_LAYER = {
  huoltorakennus: { layer: 'buildings', kind: 'building' },
  kappeli: { layer: 'buildings', kind: 'building' },
  parkkipaikka: { layer: 'areas', kind: 'area' },
  'eteläinen tie': { layer: 'paths', kind: 'path' },
  'pohjoinen tie': { layer: 'paths', kind: 'path' },
};

/** Escapes text for an XML attribute value. */
const esc = (s) =>
  s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Reads every attribute of one start tag into a plain object. */
function attrsOf(tag) {
  const out = {};
  for (const m of tag.matchAll(/([A-Za-z_:][\w:.-]*)="([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

const text = readFileSync(source, 'utf8');
const paths = [...text.matchAll(/<path\b[^>]*\/>/g)].map((m) => attrsOf(m[0]));

const sections = [];
const features = { buildings: [], areas: [], paths: [] };
const report = { sections: 0, features: 0, skipped: [] };

for (const a of paths) {
  const label = (a['data-osasto'] ?? a['data-osastot'])?.trim();
  if (label) {
    sections.push({ label, d: a.d, id: a.id });
    continue;
  }
  const alue = a['data-alue']?.trim();
  const mapping = FEATURE_LAYER[alue];
  if (!mapping) {
    report.skipped.push(a.id ?? alue ?? '(no id)');
    continue;
  }
  const name = (a['data-nimi'] ?? alue).trim();
  features[mapping.layer].push(
    `    <path id="f-${esc(a.id.replace(/^A-/, ''))}" data-kind="${mapping.kind}" data-name="${esc(name)}" d="${esc(a.d)}"/>`,
  );
  report.features += 1;
}

// Sections keep their labels. Duplicates get a numeric suffix, as the legacy import does.
const used = new Set();
const sectionLines = sections.map((s) => {
  const base = `s-${s.label.replace(/[^A-Za-z0-9_-]+/g, '') || 'x'}`;
  let id = base;
  for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
  used.add(id);
  return `    <path id="${esc(id)}" data-kind="section" data-section="${esc(s.label)}" d="${esc(s.d)}"/>`;
});
report.sections = sections.length;

const layer = (kind, name, sort, lines) =>
  lines.length
    ? `  <g data-layer="${kind}" data-name="${name}" data-visible-default="true" data-sort="${sort}">\n${lines.join('\n')}\n  </g>`
    : null;

const svg = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${IMAGE_WIDTH} ${IMAGE_HEIGHT}" data-sigma-schema="1">`,
  '  <title>Riihimäen hautausmaa (demo map)</title>',
  layer('sections', 'Osastot', 0, sectionLines),
  layer('buildings', 'Rakennukset', 3, features.buildings),
  layer('areas', 'Alueet', 4, features.areas),
  layer('paths', 'Tiet', 5, features.paths),
  '</svg>',
  '',
]
  .filter((x) => x !== null)
  .join('\n');

// Check the result with the same rules as a save.
const doc = parse(svg);
sanitize(doc, { mode: 'strict' });
const result = validate(doc);
if (result.errors.length > 0) {
  console.error(JSON.stringify(result.errors, null, 2));
  process.exit(1);
}

writeFileSync(target, svg);
console.log(
  JSON.stringify(
    {
      target,
      sections: report.sections,
      features: report.features,
      skipped: report.skipped,
      warnings: result.warnings,
    },
    null,
    2,
  ),
);

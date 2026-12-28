// The background half of a .sigma import: the tile package inside the file, stored the
// same way as an upload under the editor's background panel, and placed on the map.
import unzipper from 'unzipper';
import { parse, serialize } from '../../shared/svg/index.js';
import { ensureAllLayers } from '../../shared/svg/layers.js';
import {
  addBackgroundItemCommand,
  listBackgroundItems,
  removeBackgroundItemCommand,
} from '../../web/admin/core/editOps.js';
import { storeTileset } from './assets.js';

const MAX_MANIFEST_BYTES = 1024 * 1024;

/** True when the archive's manifest lists background tiles. */
export async function hasTilePackage(buffer) {
  try {
    const { files } = await unzipper.Open.buffer(buffer);
    const manifest = files.find((f) => f.path.replace(/^\.\//, '') === 'manifest.json');
    if (manifest.uncompressedSize > MAX_MANIFEST_BYTES) return false;
    const { tiles } = JSON.parse((await manifest.buffer()).toString('utf8'));
    return Array.isArray(tiles) && tiles.length > 0;
  } catch {
    return false;
  }
}

/** The map with every layer in place, so that nothing imported into it has nowhere to go. */
export function withAllLayers(svgText) {
  const doc = parse(svgText);
  ensureAllLayers(doc);
  return serialize(doc);
}

/**
 * The imported drawing with the current map's background layer in place of the
 * file's: importing a drawing never changes the background.
 */
export function keepBackground(importedSvg, currentSvg) {
  const next = parse(importedSvg);
  const current = parse(currentSvg);
  ensureAllLayers(next);
  ensureAllLayers(current);
  const layerOf = (doc) =>
    [...doc.documentElement.childNodes].find(
      (n) => n.nodeType === 1 && n.getAttribute('data-layer') === 'background',
    );
  next.documentElement.replaceChild(next.importNode(layerOf(current), true), layerOf(next));
  return serialize(next);
}

/**
 * Stores the file's tiles and puts them on the map.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userSub: string, buffer: Buffer,
 *   storage: object, fileName: string, svg: string, strategy: 'merge' | 'replace' }} input
 * @returns {Promise<{ svg: string, outcome: 'added' | 'replaced' | 'kept' }>}
 */
export async function importBackground(client, input) {
  const { svg, strategy, fileName } = input;
  const { tileset } = await storeTileset(client, {
    ...input,
    defaultName: fileName.replace(/\.sigma$/i, '').trim() || 'Tileset',
  });
  const doc = parse(svg);
  ensureAllLayers(doc);
  const existing = listBackgroundItems(doc);
  if (strategy === 'merge' && existing.some((item) => item.tileset === tileset.id)) {
    return { svg, outcome: 'kept' };
  }
  if (strategy === 'replace') {
    for (const item of existing) removeBackgroundItemCommand(doc, item.id).do(doc);
  }
  addBackgroundItemCommand(doc, {
    'data-tileset': tileset.id,
    'data-name': tileset.name,
    'data-dx': '0',
    'data-dy': '0',
    'data-scale': '1',
    'data-opacity': '0.6',
    'data-visible-default': 'true',
  }).do(doc);
  // A map with nothing drawn has only a placeholder view box: take the picture's size.
  if (!svg.includes('data-kind=') && !existing.length) {
    doc.documentElement.setAttribute('viewBox', `0 0 ${tileset.width} ${tileset.height}`);
  }
  return {
    svg: serialize(doc),
    outcome: strategy === 'replace' && existing.length ? 'replaced' : 'added',
  };
}

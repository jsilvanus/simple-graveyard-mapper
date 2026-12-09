import assert from 'node:assert/strict';
import test from 'node:test';
import { index, parse, serialize, validate } from '../../src/shared/svg/index.js';
import { createHistory } from '../../src/web/admin/core/commands.js';
import {
  addBackgroundItemCommand,
  listBackgroundItems,
  removeBackgroundItemCommand,
  reorderBackgroundItemCommand,
  updateBackgroundItemCommand,
} from '../../src/web/admin/core/editOps.js';
import { referencedAssetIds, referencedTilesetIds } from '../../src/server/maps/assets.js';

const LEGACY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" data-sigma-schema="1" viewBox="0 0 1000 1000">
  <g data-layer="background" data-asset="11111111-1111-1111-1111-111111111111" data-dx="10" data-dy="20" data-scale="2" data-opacity="0.5" data-visible-default="true"/>
  <g data-layer="sections"/>
  <g data-layer="roads"/>
  <g data-layer="pathways"/>
  <g data-layer="lines"/>
  <g data-layer="graves"/>
  <g data-layer="buildings"/>
  <g data-layer="trees"/>
  <g data-layer="statues"/>
  <g data-layer="paths"/>
  <g data-layer="areas"/>
</svg>`;

test('background layer group supports migrating legacy, adding tilesets, reordering, removing, and undo', () => {
  const doc = parse(LEGACY_SVG);
  const history = createHistory();

  assert.equal(listBackgroundItems(doc).length, 1);
  assert.equal(listBackgroundItems(doc)[0].isLegacy, true);
  assert.equal(listBackgroundItems(doc)[0].asset, '11111111-1111-1111-1111-111111111111');

  const addCmd = addBackgroundItemCommand(doc, {
    'data-tileset': '22222222-2222-2222-2222-222222222222',
    'data-name': 'Close-up stitch',
    'data-dx': '0',
    'data-dy': '0',
    'data-scale': '1',
    'data-opacity': '0.8',
    'data-visible-default': 'true',
  });
  history.execute(addCmd, doc);

  let items = listBackgroundItems(doc);
  assert.equal(items.length, 2);
  assert.equal(items[0].isLegacy, false);
  assert.equal(items[0].asset, '11111111-1111-1111-1111-111111111111');
  assert.equal(items[1].tileset, '22222222-2222-2222-2222-222222222222');
  assert.equal(items[1].name, 'Close-up stitch');

  // Reorder: move second item down (index 1 -> index 0)
  const reorderCmd = reorderBackgroundItemCommand(doc, items[1].id, -1);
  assert.ok(reorderCmd);
  history.execute(reorderCmd, doc);
  items = listBackgroundItems(doc);
  assert.equal(items[0].tileset, '22222222-2222-2222-2222-222222222222');
  assert.equal(items[1].asset, '11111111-1111-1111-1111-111111111111');

  // Update opacity on a specific item
  history.execute(updateBackgroundItemCommand(doc, items[0].id, { 'data-opacity': '0.9' }), doc);
  assert.equal(listBackgroundItems(doc)[0].opacity, 0.9);

  // SVG remains valid and indexer/asset-reference helpers see both
  const svgText = serialize(doc);
  const { errors } = validate(parse(svgText));
  assert.deepEqual(errors, []);
  assert.deepEqual([...referencedAssetIds(svgText)], ['11111111-1111-1111-1111-111111111111']);
  assert.deepEqual([...referencedTilesetIds(svgText)], ['22222222-2222-2222-2222-222222222222']);

  const indexedBg = index(parse(svgText)).layers.find((l) => l.layer === 'background');
  assert.equal(indexedBg.backgrounds.length, 2);

  // Remove and undo back to legacy
  history.execute(removeBackgroundItemCommand(doc, items[0].id), doc);
  assert.equal(listBackgroundItems(doc).length, 1);

  history.undo(doc); // undo remove
  history.undo(doc); // undo update
  history.undo(doc); // undo reorder
  history.undo(doc); // undo add (+ migration)
  assert.equal(listBackgroundItems(doc).length, 1);
  assert.equal(listBackgroundItems(doc)[0].isLegacy, true);
});

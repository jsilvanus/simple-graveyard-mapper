import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../../../src/shared/svg/index.js';
import { createHistory } from '../../../../src/web/admin/core/commands.js';
import {
  BackgroundMoveLockedError,
  listBackgroundItems,
  updateBackgroundItemCommand,
} from '../../../../src/web/admin/core/editOps.js';

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" data-sigma-schema="1" viewBox="0 0 1000 1000">
  <g data-layer="background">
    <g id="bg-1" data-name="Plan" data-asset="11111111-1111-1111-1111-111111111111" data-dx="10" data-dy="20" data-scale="2" data-opacity="0.5" data-visible-default="true"/>
  </g>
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

function firstItem(doc) {
  return listBackgroundItems(doc)[0];
}

test('move-locked background refuses every placement change (dx, dy, scale)', () => {
  const doc = parse(SVG);
  const id = firstItem(doc).id;
  for (const changes of [
    { 'data-dx': '99' },
    { 'data-dy': '99' },
    { 'data-scale': '3' },
    { 'data-dx': '1', 'data-opacity': '0.2' },
  ]) {
    assert.throws(
      () => updateBackgroundItemCommand(doc, id, changes, undefined, { moveLocked: true }),
      BackgroundMoveLockedError,
    );
  }
  const item = firstItem(doc);
  assert.equal(item.dx, 10);
  assert.equal(item.dy, 20);
  assert.equal(item.scale, 2);
});

test('move-locked background still allows non-placement changes', () => {
  const doc = parse(SVG);
  const history = createHistory();
  const id = firstItem(doc).id;
  history.execute(
    updateBackgroundItemCommand(
      doc,
      id,
      { 'data-opacity': '0.8', 'data-name': 'Kartta' },
      undefined,
      {
        moveLocked: true,
      },
    ),
    doc,
  );
  const item = firstItem(doc);
  assert.equal(item.opacity, 0.8);
  assert.equal(item.name, 'Kartta');
  assert.equal(item.dx, 10);
});

test('without the move lock, placement changes apply and undo restores them', () => {
  const doc = parse(SVG);
  const history = createHistory();
  const id = firstItem(doc).id;
  history.execute(updateBackgroundItemCommand(doc, id, { 'data-dx': '55' }), doc);
  assert.equal(firstItem(doc).dx, 55);
  history.undo(doc);
  assert.equal(firstItem(doc).dx, 10);
});

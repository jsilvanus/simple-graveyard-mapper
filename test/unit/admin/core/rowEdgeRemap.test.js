import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, validate } from '../../../../src/shared/svg/index.js';
import { createHistory } from '../../../../src/web/admin/core/commands.js';
import {
  deleteVertexCommand,
  insertVertexCommand,
  resolve,
} from '../../../../src/web/admin/core/editOps.js';

const DOC = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="lines" data-name="lines" data-visible-default="true" data-sort="2">
    <polygon id="l-22-52-single" data-kind="line" data-section="22" data-line="52" data-side="single" data-start="1" data-end="3" data-headstone-edge="3" data-entry-edge="1" points="0,0 10,0 10,10 0,10"/>
  </g>
</svg>`;

const attrs = (doc) => {
  const el = resolve(doc, 'l-22-52-single');
  return ['data-start', 'data-end', 'data-headstone-edge', 'data-entry-edge'].map((n) =>
    el.getAttribute(n),
  );
};

test('deleting a vertex keeps row edge indices inside the polygon', () => {
  const doc = parse(DOC);
  const history = createHistory();
  history.execute(deleteVertexCommand(doc, 'l-22-52-single', 0), doc);
  const n = resolve(doc, 'l-22-52-single').getAttribute('points').split(' ').length;
  assert.equal(n, 3);
  const [start, end] = attrs(doc);
  assert.ok(Number(start) < 3 && Number(end) < 3 && start !== end);
  assert.equal(validate(doc).errors.filter((e) => e.rule === 5).length, 0);
  history.undo(doc);
  assert.deepEqual(attrs(doc), ['1', '3', '3', '1']);
});

test('inserting a vertex shifts edges after the insertion point', () => {
  const doc = parse(DOC);
  const history = createHistory();
  history.execute(insertVertexCommand(doc, 'l-22-52-single', 0, { x: 5, y: 0 }), doc);
  assert.deepEqual(attrs(doc), ['2', '4', '4', '2']);
  assert.equal(validate(doc).errors.filter((e) => e.rule === 5).length, 0);
  history.undo(doc);
  assert.deepEqual(attrs(doc), ['1', '3', '3', '1']);
});

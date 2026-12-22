import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diff, parse, serialize } from '../../src/shared/svg/index.js';
import { walkElements } from '../../src/shared/svg/xml.js';
import {
  mergeOthersIntoDocument,
  mergeRemoteMap,
  serverMapDecision,
} from '../../src/web/admin/editor/collaborationSync.js';

// Map text with a background item, a section and rows (each row is a polygon in the lines layer).
const BG = `<g data-layer="background" data-visible-default="true" data-sort="0"><g id="bg" data-tileset="tiles.sigma" data-dx="0" data-dy="0" data-scale="1" data-opacity="1" data-name="Map"/></g>`;
const SECTION = `<g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>`;
const row = (n, points = '10,10 40,10 40,20 10,20', start = 0) =>
  `<polygon id="l-A-${n}" data-kind="line" data-section="A" data-line="${n}" data-side="single" data-start="${start}" data-end="2" data-grave-count="3" points="${points}"/>`;
const map = (rows, withBackground = true) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">${withBackground ? BG : ''}${SECTION}<g data-layer="lines" data-visible-default="true" data-sort="2">${rows.join('')}</g><g data-layer="graves" data-visible-default="false" data-sort="3"/></svg>`;

/**
 * What the editor does after its own save returns, over the in-place merge the editor uses:
 * no others' changes keeps the local document; a merge that conflicts keeps it with the base
 * at the sent map; otherwise others' changes are merged into it and the returned map is the base.
 */
function mergeAfterSave({ sentSvg, localSvg, returnedSvg }) {
  const others = diff(parse(sentSvg), parse(returnedSvg));
  if (others.added.length === 0 && others.removed.length === 0 && others.changed.length === 0) {
    return { svg: localSvg, baseSvg: returnedSvg, changed: false };
  }
  const local = parse(localSvg);
  const result = mergeOthersIntoDocument(local, {
    acknowledgedSvg: sentSvg,
    remoteSvg: returnedSvg,
  });
  if (result.conflicts.length > 0) {
    return { svg: localSvg, baseSvg: sentSvg, changed: false };
  }
  return { svg: serialize(local), baseSvg: returnedSvg, changed: true };
}

const elements = (svg) => [...walkElements(parse(svg).documentElement)];
const ids = (svg) =>
  elements(svg)
    .map((e) => e.getAttribute('id'))
    .filter(Boolean);
const rowIn = (svg, id) => elements(svg).find((e) => e.getAttribute('id') === id) ?? null;

/** Ids that the next save would remove from the base, judged by the diff the server uses. */
function removedByNextSave(baseSvg, nextSvg) {
  return diff(parse(baseSvg), parse(nextSvg)).removed.map((change) => change.id);
}

// L1: B adds a row; A saves twice. B's row survives and is in A's document.
test('L1 a row another editor added survives two saves of this editor', () => {
  const sentA = map([row(1, '10,10 40,10 40,30 10,30')]);
  const returnedA = map([row(1, '10,10 40,10 40,30 10,30'), row(2, '60,10 90,10 90,20 60,20')]);
  const merged = mergeAfterSave({
    sentSvg: sentA,
    localSvg: map([row(1, '10,10 40,10 40,30 10,30')]),
    returnedSvg: returnedA,
  });
  assert.equal(merged.changed, true);
  assert.ok(ids(merged.svg).includes('l-A-2'), 'B row is in the document');
  assert.ok(!removedByNextSave(merged.baseSvg, merged.svg).includes('l-A-2'));
});

// L2: B changes row 2; A saves a change to row 1. B's change stays.
test('L2 a change another editor made to another row stays', () => {
  const sentA = map([row(1, '10,10 40,10 40,30 10,30'), row(2)]);
  const returnedA = map([row(1, '10,10 40,10 40,30 10,30'), row(2, '60,10 90,10 90,40 60,40')]);
  const local = map([row(1, '10,10 40,10 40,30 10,30'), row(2)]);
  const merged = mergeAfterSave({ sentSvg: sentA, localSvg: local, returnedSvg: returnedA });
  assert.equal(merged.changed, true);
  assert.match(merged.svg, /60,10 90,10 90,40 60,40/);
});

// L3: B deletes row 2; the row stays deleted and is gone from A's document.
test('L3 a row another editor deleted is removed here and stays deleted', () => {
  const sentA = map([row(1, '10,10 40,10 40,30 10,30'), row(2)]);
  const returnedA = map([row(1, '10,10 40,10 40,30 10,30')]);
  const local = map([row(1, '10,10 40,10 40,30 10,30'), row(2)]);
  const merged = mergeAfterSave({ sentSvg: sentA, localSvg: local, returnedSvg: returnedA });
  assert.equal(merged.changed, true);
  assert.equal(rowIn(merged.svg, 'l-A-2'), null);
  assert.ok(ids(merged.svg).includes('l-A-1'));
});

// L4: mergeRemoteMap with a row another editor added: no exception, same layer.
test('L4 a remote row added into a layer merges without an exception', () => {
  const acknowledged = map([row(1)]);
  const local = map([row(1, '10,10 40,10 40,30 10,30')]);
  const remote = map([row(1), row(9, '70,10 95,10 95,20 70,20')]);
  const result = mergeRemoteMap({
    acknowledgedSvg: acknowledged,
    localSvg: local,
    remoteSvg: remote,
  });
  assert.deepEqual(result.conflicts, []);
  const added = rowIn(result.svg, 'l-A-9');
  assert.ok(added, 'row 9 is in the document');
  assert.equal(added.parentNode.getAttribute('data-layer'), 'lines');
});

// L5: mergeRemoteMap with a row another editor removed: no exception, the row goes.
test('L5 a remote row removed merges without an exception', () => {
  const acknowledged = map([row(1), row(2)]);
  const local = map([row(1), row(2)]);
  const remote = map([row(1)]);
  const result = mergeRemoteMap({
    acknowledgedSvg: acknowledged,
    localSvg: local,
    remoteSvg: remote,
  });
  assert.deepEqual(result.conflicts, []);
  assert.equal(rowIn(result.svg, 'l-A-2'), null);
});

// L6: text changed in a group with an id must not replace the group's children.
test('L6 a group with an id keeps its children when its text changes', () => {
  const group = (text) => `<g id="grp" data-kind="note">${row(5)}<text id="t1">${text}</text></g>`;
  const acknowledged = map([group('old')]);
  const local = map([group('old').replace('data-kind="note"', 'data-kind="note" data-mine="1"')]);
  const remote = map([group('new')]);
  const result = mergeRemoteMap({
    acknowledgedSvg: acknowledged,
    localSvg: local,
    remoteSvg: remote,
  });
  assert.ok(rowIn(result.svg, 'grp'));
  assert.ok(rowIn(result.svg, 'l-A-5'), 'the child row is still in the group');
});

// L7: this editor edits row 1 again while its save is in flight; B added row 9.
test('L7 edits made during a save and another editor\u2019s row both survive', () => {
  const sent = map([row(1)]);
  const localNow = map([row(1, '10,10 45,10 45,30 10,30')]);
  const returned = map([row(1), row(9, '70,10 95,10 95,20 70,20')]);
  const merged = mergeAfterSave({ sentSvg: sent, localSvg: localNow, returnedSvg: returned });
  assert.equal(merged.changed, true);
  assert.match(merged.svg, /10,10 45,10 45,30 10,30/);
  assert.ok(ids(merged.svg).includes('l-A-9'));
});

// L8: both editors changed the same row: the local document is kept, the base stays at the sent map.
test('L8 the same row changed by both editors is a conflict and nothing is overwritten', () => {
  const sent = map([row(1)]);
  const local = map([row(1, '10,10 40,10 40,30 10,30')]);
  const returned = map([row(1, '10,10 50,10 50,20 10,20')]);
  const merged = mergeAfterSave({ sentSvg: sent, localSvg: local, returnedSvg: returned });
  assert.equal(merged.changed, false);
  assert.equal(merged.svg, local);
  assert.equal(merged.baseSvg, sent);
});

// L9: one editor alone: nothing to merge, the document is not replaced.
test('L9 a save with no changes from others keeps the local document', () => {
  const sent = map([row(1)]);
  const local = map([row(1), row(2, '60,10 90,10 90,20 60,20')]);
  const merged = mergeAfterSave({ sentSvg: sent, localSvg: local, returnedSvg: sent });
  assert.equal(merged.changed, false);
  assert.equal(merged.svg, local);
  assert.equal(merged.baseSvg, sent);
});

// L11: L1 to L3 with the background item present: it stays, in its layer.
test('L11 background items stay the same through the merges of L1 to L3', () => {
  const merged = mergeAfterSave({
    sentSvg: map([row(1)]),
    localSvg: map([row(1)]),
    returnedSvg: map([row(1), row(2)]),
  });
  assert.equal(merged.changed, true);
  const bg = rowIn(merged.svg, 'bg');
  assert.ok(bg, 'background item kept');
  assert.equal(bg.parentNode.getAttribute('data-layer'), 'background');
  assert.ok(ids(merged.svg).includes('l-A-2'));
});

// L10: an answer older than this editor's version (sent before its save) is ignored, even
// when it arrives after the save; a save in flight or a gesture defers it; a newer answer applies.
test('L10 an older answer is ignored, and a newer one waits for a save or a gesture', () => {
  const base = { expectedLock: null, saveInFlight: false, gestureActive: false };
  assert.equal(serverMapDecision({ ...base, serverLock: 4, localLock: 5 }), 'ignore');
  assert.equal(serverMapDecision({ ...base, serverLock: 5, localLock: 5 }), 'ignore');
  assert.equal(
    serverMapDecision({ ...base, serverLock: 6, localLock: 5, expectedLock: 7 }),
    'ignore',
  );
  assert.equal(
    serverMapDecision({ ...base, serverLock: 6, localLock: 5, saveInFlight: true }),
    'wait-save',
  );
  assert.equal(
    serverMapDecision({ ...base, serverLock: 6, localLock: 5, gestureActive: true }),
    'wait-gesture',
  );
  assert.equal(serverMapDecision({ ...base, serverLock: 6, localLock: 5 }), 'apply');
});

// L12 (unit): A deletes row 1 while B adds row 2 to the same layer. The root element has no id;
// its text (whitespace between rows) changes on both sides, which must not count as a conflict.
test('L12 a row deleted here and a row added there merge without a conflict', () => {
  const acknowledged = map([row(1)]);
  const local = map([]);
  const remote = map([row(1), row(2, '60,10 90,10 90,20 60,20')]);
  const result = mergeOthersIntoDocument(parse(local), {
    acknowledgedSvg: acknowledged,
    remoteSvg: remote,
  });
  assert.deepEqual(result.conflicts, []);
});

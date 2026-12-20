import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHistory, DEFAULT_HISTORY_LIMIT } from '../../../../src/web/admin/core/commands.js';

/** A command that adds `delta` to doc.value, with its exact inverse. */
function add(delta, mergeKey) {
  return {
    label: `add ${delta}`,
    mergeKey,
    do: (doc) => {
      doc.value += delta;
    },
    undo: (doc) => {
      doc.value -= delta;
    },
  };
}

test('execute, undo and redo restore state', () => {
  const doc = { value: 0 };
  const history = createHistory();
  history.execute(add(2), doc);
  history.execute(add(3), doc);
  assert.equal(doc.value, 5);
  assert.equal(history.undo(doc), true);
  assert.equal(doc.value, 2);
  assert.equal(history.redo(doc), true);
  assert.equal(doc.value, 5);
  assert.equal(history.redo(doc), false);
});

test('a new command clears the redo stack', () => {
  const doc = { value: 0 };
  const history = createHistory();
  history.execute(add(1), doc);
  history.undo(doc);
  assert.equal(history.canRedo(), true);
  history.execute(add(4), doc);
  assert.equal(history.canRedo(), false);
  assert.equal(doc.value, 4);
});

test('undo on an empty stack does nothing', () => {
  const doc = { value: 7 };
  const history = createHistory();
  assert.equal(history.undo(doc), false);
  assert.equal(doc.value, 7);
});

test('consecutive commands with the same merge key become one undo step', () => {
  const doc = { value: 0 };
  const history = createHistory();
  history.execute(add(1, 'nudge'), doc);
  history.execute(add(1, 'nudge'), doc);
  history.execute(add(1, 'nudge'), doc);
  assert.equal(history.size, 1);
  assert.equal(doc.value, 3);
  history.undo(doc);
  assert.equal(doc.value, 0);
  history.redo(doc);
  assert.equal(doc.value, 3);
});

test('a different merge key or no key starts a new step', () => {
  const doc = { value: 0 };
  const history = createHistory();
  history.execute(add(1, 'nudge'), doc);
  history.execute(add(1), doc);
  history.execute(add(1, 'nudge'), doc);
  assert.equal(history.size, 3);
});

test('history keeps at most 100 steps by default and drops the oldest', () => {
  assert.equal(DEFAULT_HISTORY_LIMIT, 100);
  const doc = { value: 0 };
  const history = createHistory();
  for (let i = 0; i < 150; i++) history.execute(add(1), doc);
  assert.equal(history.size, 100);
  let undone = 0;
  while (history.undo(doc)) undone += 1;
  assert.equal(undone, 100);
  assert.equal(doc.value, 50);
});

test('clear forgets everything', () => {
  const doc = { value: 0 };
  const history = createHistory({ limit: 5 });
  history.execute(add(1), doc);
  history.clear();
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
});

test('a whole drag with one merge key is one undo step, even past the history limit', () => {
  const doc = { value: 0 };
  const history = createHistory();
  const drag = 'bg-move:bg-1:1';
  for (let i = 0; i < DEFAULT_HISTORY_LIMIT + 50; i += 1) {
    history.execute(add(1, drag), doc);
  }
  assert.equal(doc.value, DEFAULT_HISTORY_LIMIT + 50);
  assert.equal(history.size, 1);
  assert.equal(history.undo(doc), true);
  assert.equal(doc.value, 0);
  assert.equal(history.canUndo(), false);
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { moveAvailability, reorderPlan } from '../../../src/web/admin/editor/photoOrder.js';

const photos = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

/** Applies a plan to a list of { id, sort } and returns the ids in the new order. */
function apply(list, plan) {
  const sorted = list.map((p) => ({ ...p }));
  for (const write of plan) {
    sorted.find((p) => p.id === write.id).sort = write.sort;
  }
  return sorted.sort((x, y) => x.sort - y.sort).map((p) => p.id);
}

describe('photo reorder plan', () => {
  it('moving the middle photo up swaps it with the first', () => {
    const plan = reorderPlan(photos, 1, -1);
    assert.deepEqual(
      apply(
        photos.map((p, i) => ({ ...p, sort: i })),
        plan,
      ),
      ['b', 'a', 'c'],
    );
  });

  it('moving the first photo down swaps it with the second', () => {
    const plan = reorderPlan(photos, 0, 1);
    assert.deepEqual(
      apply(
        photos.map((p, i) => ({ ...p, sort: i })),
        plan,
      ),
      ['b', 'a', 'c'],
    );
  });

  it('gives each moved photo its position, so equal sort values are fixed', () => {
    const equal = photos.map((p) => ({ ...p, sort: 0 }));
    const plan = reorderPlan(equal, 2, -1);
    assert.deepEqual(plan, [
      { id: 'c', sort: 1 },
      { id: 'b', sort: 2 },
    ]);
  });

  it('a move past either end is an empty plan', () => {
    assert.deepEqual(reorderPlan(photos, 0, -1), []);
    assert.deepEqual(reorderPlan(photos, 2, 1), []);
  });

  it('an index outside the list is an empty plan', () => {
    assert.deepEqual(reorderPlan(photos, 5, 1), []);
    assert.deepEqual(reorderPlan(photos, -1, 1), []);
  });

  it('move buttons are enabled only where a move is possible', () => {
    assert.deepEqual(moveAvailability(0, 3), { up: false, down: true });
    assert.deepEqual(moveAvailability(1, 3), { up: true, down: true });
    assert.deepEqual(moveAvailability(2, 3), { up: true, down: false });
    assert.deepEqual(moveAvailability(0, 1), { up: false, down: false });
  });
});

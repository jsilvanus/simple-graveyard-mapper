import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RETRY_MAX_MS,
  RETRY_MIN_MS,
  createAutosave,
} from '../../../../src/web/admin/core/autosave.js';

/** Fake timers: setTimer stores callbacks, `run` fires the latest one. */
function fakeTimers() {
  const timers = new Map();
  let next = 1;
  return {
    setTimer(fn) {
      const id = next++;
      timers.set(id, fn);
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    get pending() {
      return timers.size;
    },
    fire() {
      const [id, fn] = [...timers.entries()].at(-1) ?? [];
      if (id === undefined) return false;
      timers.delete(id);
      fn();
      return true;
    },
  };
}

/** A save that resolves when the test says so. */
function deferredSaver() {
  const calls = [];
  const fn = (lockVersion) =>
    new Promise((resolve, reject) => {
      calls.push({ lockVersion, resolve, reject });
    });
  return { fn, calls };
}

const tick = () => new Promise((r) => setImmediate(r));

test('a change is saved after the debounce, and not before', async () => {
  const timers = fakeTimers();
  const saver = deferredSaver();
  const ctl = createAutosave({ save: saver.fn, lockVersion: 3, ...timers, debounceMs: 2000 });
  ctl.markDirty();
  assert.equal(ctl.status, 'dirty');
  assert.equal(saver.calls.length, 0);
  timers.fire();
  assert.equal(saver.calls.length, 1);
  assert.equal(saver.calls[0].lockVersion, 3);
  assert.equal(ctl.status, 'saving');
  saver.calls[0].resolve({ lock_version: 4 });
  await tick();
  assert.equal(ctl.status, 'clean');
  assert.equal(ctl.lockVersion, 4);
});

test('repeated changes restart the debounce timer', () => {
  const timers = fakeTimers();
  const saver = deferredSaver();
  const ctl = createAutosave({ save: saver.fn, lockVersion: 0, ...timers });
  ctl.markDirty();
  ctl.markDirty();
  ctl.markDirty();
  assert.equal(timers.pending, 1);
});

test('only one save is in flight; changes made meanwhile are saved next', async () => {
  const timers = fakeTimers();
  const saver = deferredSaver();
  const ctl = createAutosave({ save: saver.fn, lockVersion: 1, ...timers });
  ctl.markDirty();
  timers.fire();
  ctl.markDirty(); // a change while the first save is in flight
  const waiting = ctl.flushNow();
  assert.equal(saver.calls.length, 1, 'no second request while one is in flight');
  saver.calls[0].resolve({ lock_version: 2 });
  await tick();
  assert.equal(saver.calls.length, 2, 'the change made meanwhile is saved next');
  assert.equal(saver.calls[1].lockVersion, 2);
  saver.calls[1].resolve({ lock_version: 3 });
  await waiting;
  assert.equal(ctl.status, 'clean');
  assert.equal(ctl.lockVersion, 3);
});

test('409 stops autosave and reports a conflict', async () => {
  const timers = fakeTimers();
  const saver = deferredSaver();
  const ctl = createAutosave({ save: saver.fn, lockVersion: 5, ...timers });
  ctl.markDirty();
  timers.fire();
  saver.calls[0].reject(Object.assign(new Error('stale'), { status: 409 }));
  await tick();
  assert.equal(ctl.status, 'conflict');
  ctl.markDirty();
  assert.equal(ctl.status, 'conflict', 'no new save scheduled while in conflict');
  assert.equal(timers.pending, 0);
});

test('keep mine adopts the new lock version and saves', async () => {
  const timers = fakeTimers();
  const saver = deferredSaver();
  const ctl = createAutosave({ save: saver.fn, lockVersion: 5, ...timers });
  ctl.markDirty();
  timers.fire();
  saver.calls[0].reject(Object.assign(new Error('stale'), { status: 409 }));
  await tick();
  const kept = ctl.keepMine(9);
  assert.equal(saver.calls.length, 2);
  assert.equal(saver.calls[1].lockVersion, 9);
  saver.calls[1].resolve({ lock_version: 10 });
  await kept;
  assert.equal(ctl.status, 'clean');
  assert.equal(ctl.lockVersion, 10);
});

test('reload accepts the server version without saving', async () => {
  const timers = fakeTimers();
  const saver = deferredSaver();
  const ctl = createAutosave({ save: saver.fn, lockVersion: 5, ...timers });
  ctl.markDirty();
  timers.fire();
  saver.calls[0].reject(Object.assign(new Error('stale'), { status: 409 }));
  await tick();
  ctl.acceptServerVersion(7);
  assert.equal(ctl.status, 'clean');
  assert.equal(ctl.lockVersion, 7);
  assert.equal(saver.calls.length, 1);
});

test('other failures go to error and are retried on the next change', async () => {
  const timers = fakeTimers();
  const saver = deferredSaver();
  const ctl = createAutosave({ save: saver.fn, lockVersion: 0, ...timers });
  ctl.markDirty();
  timers.fire();
  saver.calls[0].reject(Object.assign(new Error('network'), { status: 503 }));
  await tick();
  assert.equal(ctl.status, 'error');
  ctl.markDirty();
  assert.equal(ctl.status, 'dirty');
  timers.fire();
  assert.equal(saver.calls.length, 2);
});

test('a failed save retries by itself after a pause, and stops once it succeeds', async () => {
  const delays = [];
  const pending = new Map();
  let next = 1;
  const setTimer = (fn, ms) => {
    const id = next++;
    delays.push(ms);
    pending.set(id, fn);
    return id;
  };
  const clearTimer = (id) => pending.delete(id);
  const fire = () => {
    const [id, fn] = [...pending.entries()].at(-1) ?? [];
    if (id === undefined) return false;
    pending.delete(id);
    fn();
    return true;
  };
  const saver = deferredSaver();
  const ctl = createAutosave({
    save: saver.fn,
    lockVersion: 1,
    setTimer,
    clearTimer,
    debounceMs: 1000,
  });
  ctl.markDirty();
  fire();
  saver.calls[0].reject(Object.assign(new Error('Bad Gateway'), { status: 502 }));
  await tick();
  assert.equal(ctl.status, 'error');
  assert.equal(pending.size, 1, 'a retry is scheduled without any new edit');
  assert.equal(delays.at(-1), RETRY_MIN_MS);

  fire();
  assert.equal(saver.calls.length, 2);
  saver.calls[1].resolve({ lock_version: 2 });
  await tick();
  assert.equal(ctl.status, 'clean');
  assert.equal(ctl.lastError, null);
  assert.equal(pending.size, 0);
});

test('repeated failures back off and stay under the maximum pause', async () => {
  const delays = [];
  const pending = new Map();
  let next = 1;
  const setTimer = (fn, ms) => {
    const id = next++;
    delays.push(ms);
    pending.set(id, fn);
    return id;
  };
  const clearTimer = (id) => pending.delete(id);
  const saver = deferredSaver();
  const ctl = createAutosave({
    save: saver.fn,
    lockVersion: 1,
    setTimer,
    clearTimer,
    debounceMs: 1000,
  });
  ctl.markDirty();
  for (let i = 0; i < 8; i++) {
    const [id, fn] = [...pending.entries()].at(-1) ?? [];
    if (id === undefined) break;
    pending.delete(id);
    fn();
    const call = saver.calls.at(-1);
    call.reject(Object.assign(new Error('down'), { status: 0 }));
    await tick();
  }
  const retries = delays.slice(1);
  assert.deepEqual(retries.slice(0, 4), [
    RETRY_MIN_MS,
    RETRY_MIN_MS * 2,
    RETRY_MIN_MS * 4,
    RETRY_MIN_MS * 8,
  ]);
  assert.ok(Math.max(...retries) <= RETRY_MAX_MS);
  assert.equal(ctl.status, 'error');
});

test('a conflict is not retried by itself', async () => {
  const timers = fakeTimers();
  const saver = deferredSaver();
  const ctl = createAutosave({ save: saver.fn, lockVersion: 1, ...timers, debounceMs: 1000 });
  ctl.markDirty();
  timers.fire();
  saver.calls[0].reject(Object.assign(new Error('conflict'), { status: 409 }));
  await tick();
  assert.equal(ctl.status, 'conflict');
  assert.equal(timers.pending, 0);
});

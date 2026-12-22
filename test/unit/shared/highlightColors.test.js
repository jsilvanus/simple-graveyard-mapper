import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HIGHLIGHT_BUILTIN,
  COLOR_STORAGE_KEY,
  loadColorChoices,
  pickColorDefaults,
  saveColorChoices,
} from '../../../src/web/shared/highlightColors.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

test('pickColorDefaults keeps only valid six-digit hex colours per level', () => {
  assert.deepEqual(
    pickColorDefaults({ section: '#7b2cbf', line: 'red', grave: '#ABCDEF', extra: '#000000' }),
    { section: '#7b2cbf', grave: '#ABCDEF' },
  );
  assert.deepEqual(pickColorDefaults(null), {});
  assert.deepEqual(pickColorDefaults('#7b2cbf'), {});
});

test('built-in colours are three distinct hex values', () => {
  const values = Object.values(HIGHLIGHT_BUILTIN);
  assert.equal(new Set(values).size, 3);
  for (const value of values) assert.match(value, /^#[0-9a-f]{6}$/i);
});

test('saved choices round-trip, and an empty set clears the key', () => {
  const storage = memoryStorage();
  saveColorChoices({ line: '#009e73' }, storage);
  assert.deepEqual(loadColorChoices(storage), { line: '#009e73' });
  saveColorChoices({}, storage);
  assert.equal(storage.getItem(COLOR_STORAGE_KEY), null);
});

test('broken stored values are ignored', () => {
  const storage = memoryStorage();
  storage.setItem(COLOR_STORAGE_KEY, '{not json');
  assert.deepEqual(loadColorChoices(storage), {});
  storage.setItem(COLOR_STORAGE_KEY, JSON.stringify({ section: 'blue' }));
  assert.deepEqual(loadColorChoices(storage), {});
});

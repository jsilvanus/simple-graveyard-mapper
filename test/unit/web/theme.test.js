import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyTheme,
  getThemeChoice,
  initTheme,
  nextThemeChoice,
  normalizeThemeChoice,
  readThemeChoice,
  resolveTheme,
  setThemeChoice,
  THEME_KEY,
  writeThemeChoice,
} from '../../../src/web/shared/theme.js';

function fakeStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = String(value);
    },
  };
}

function fakeRoot() {
  const attrs = {};
  return {
    attrs,
    setAttribute: (name, value) => {
      attrs[name] = value;
    },
  };
}

function fakeMedia(matches) {
  const listeners = new Set();
  return {
    matches,
    addEventListener: (_type, fn) => listeners.add(fn),
    removeEventListener: (_type, fn) => listeners.delete(fn),
    set(value) {
      this.matches = value;
      for (const fn of listeners) fn();
    },
    listenerCount: () => listeners.size,
  };
}

describe('theme choice', () => {
  it('accepts light, dark and system, and falls back to system', () => {
    assert.equal(normalizeThemeChoice('light'), 'light');
    assert.equal(normalizeThemeChoice('dark'), 'dark');
    assert.equal(normalizeThemeChoice('system'), 'system');
    assert.equal(normalizeThemeChoice('blue'), 'system');
    assert.equal(normalizeThemeChoice(null), 'system');
  });

  it('resolves an explicit choice, and system from the OS preference', () => {
    assert.equal(resolveTheme('light', true), 'light');
    assert.equal(resolveTheme('dark', false), 'dark');
    assert.equal(resolveTheme('system', true), 'dark');
    assert.equal(resolveTheme('system', false), 'light');
  });

  it('cycles system → light → dark → system', () => {
    assert.equal(nextThemeChoice('system'), 'light');
    assert.equal(nextThemeChoice('light'), 'dark');
    assert.equal(nextThemeChoice('dark'), 'system');
    assert.equal(nextThemeChoice('junk'), 'light');
  });

  it('reads and writes the sigma-theme key, tolerating missing or broken storage', () => {
    assert.equal(THEME_KEY, 'sigma-theme');
    const storage = fakeStorage({ [THEME_KEY]: 'dark' });
    assert.equal(readThemeChoice(storage), 'dark');
    assert.equal(writeThemeChoice(storage, 'light'), 'light');
    assert.equal(storage.data[THEME_KEY], 'light');
    assert.equal(readThemeChoice(null), 'system');
    const broken = {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('blocked');
      },
    };
    assert.equal(readThemeChoice(broken), 'system');
    assert.equal(writeThemeChoice(broken, 'dark'), 'dark');
  });

  it('applies the resolved theme as data-theme on the root', () => {
    const root = fakeRoot();
    assert.equal(applyTheme(root, 'system', true), 'dark');
    assert.equal(root.attrs['data-theme'], 'dark');
    assert.equal(applyTheme(root, 'light', true), 'light');
    assert.equal(root.attrs['data-theme'], 'light');
  });
});

describe('initTheme / setThemeChoice', () => {
  it('uses the stored choice, and follows OS changes only while on system', () => {
    const root = fakeRoot();
    const media = fakeMedia(false);
    const storage = fakeStorage({ [THEME_KEY]: 'system' });
    assert.equal(initTheme({ root, storage, media }), 'system');
    assert.equal(root.attrs['data-theme'], 'light');

    media.set(true);
    assert.equal(root.attrs['data-theme'], 'dark');

    setThemeChoice('light');
    media.set(false);
    media.set(true);
    assert.equal(root.attrs['data-theme'], 'light');
    assert.equal(storage.data[THEME_KEY], 'light');
    assert.equal(getThemeChoice(), 'light');
  });

  it('does not stack listeners when initialised again', () => {
    const media = fakeMedia(false);
    initTheme({ root: fakeRoot(), storage: fakeStorage(), media });
    initTheme({ root: fakeRoot(), storage: fakeStorage(), media });
    assert.equal(media.listenerCount(), 1);
  });
});

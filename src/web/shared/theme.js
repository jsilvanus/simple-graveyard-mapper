// Theme choice for the Sigma pages: light, dark or system (follow the OS).
// The choice is stored in localStorage under THEME_KEY. The resolved theme (light or
// dark) is the data-theme attribute on the document root; every colour is a CSS custom
// property defined per theme in theme.css. The helpers below are pure so they can be
// unit tested; initTheme() and setThemeChoice() touch the browser.

export const THEME_KEY = 'sigma-theme';
export const THEME_CHOICES = Object.freeze(['system', 'light', 'dark']);
export const DEFAULT_THEME_CHOICE = 'system';

/**
 * @param {unknown} value
 * @returns {'system' | 'light' | 'dark'} the value, or the default for anything unknown
 */
export function normalizeThemeChoice(value) {
  return THEME_CHOICES.includes(value) ? value : DEFAULT_THEME_CHOICE;
}

/**
 * The theme to show: an explicit light or dark choice wins; system follows the OS.
 * @param {string} choice
 * @param {boolean} prefersDark
 * @returns {'light' | 'dark'}
 */
export function resolveTheme(choice, prefersDark) {
  if (choice === 'light' || choice === 'dark') return choice;
  return prefersDark ? 'dark' : 'light';
}

/**
 * The next choice when the toggle is pressed: system, light, dark, system, …
 * @param {string} choice
 */
export function nextThemeChoice(choice) {
  const index = THEME_CHOICES.indexOf(normalizeThemeChoice(choice));
  return THEME_CHOICES[(index + 1) % THEME_CHOICES.length];
}

/**
 * @param {{ getItem(key: string): string | null } | null | undefined} storage
 * @returns {'system' | 'light' | 'dark'}
 */
export function readThemeChoice(storage) {
  try {
    return normalizeThemeChoice(storage?.getItem(THEME_KEY));
  } catch {
    return DEFAULT_THEME_CHOICE;
  }
}

/**
 * @param {{ setItem(key: string, value: string): void } | null | undefined} storage
 * @param {string} choice
 * @returns {'system' | 'light' | 'dark'} the normalised choice that was stored
 */
export function writeThemeChoice(storage, choice) {
  const value = normalizeThemeChoice(choice);
  try {
    storage?.setItem(THEME_KEY, value);
  } catch {
    // Storage blocked (private mode): the choice still applies for this page.
  }
  return value;
}

/**
 * Sets data-theme on the root element.
 * @param {{ setAttribute(name: string, value: string): void }} root
 * @param {string} choice
 * @param {boolean} prefersDark
 * @returns {'light' | 'dark'} the resolved theme
 */
export function applyTheme(root, choice, prefersDark) {
  const resolved = resolveTheme(normalizeThemeChoice(choice), prefersDark);
  root.setAttribute('data-theme', resolved);
  return resolved;
}

/** The browser's own pieces, or null where they are missing (tests, server). */
function browserEnv() {
  const g = globalThis;
  let storage = null;
  try {
    storage = g.localStorage ?? null;
  } catch {
    storage = null;
  }
  const media =
    typeof g.matchMedia === 'function' ? g.matchMedia('(prefers-color-scheme: dark)') : null;
  return { root: g.document?.documentElement ?? null, storage, media };
}

const state = {
  choice: DEFAULT_THEME_CHOICE,
  root: null,
  storage: null,
  media: null,
  onChange: null,
};

function applyCurrent() {
  if (state.root) applyTheme(state.root, state.choice, state.media?.matches === true);
}

/**
 * Reads the stored choice and applies it. While the choice is system, the page follows
 * OS changes. Call once per page, before the first render.
 * @param {{ root?: object | null, storage?: object | null, media?: object | null }} [env]
 * @returns {'system' | 'light' | 'dark'}
 */
export function initTheme(env = browserEnv()) {
  if (state.media && state.onChange) state.media.removeEventListener?.('change', state.onChange);
  state.root = env.root ?? null;
  state.storage = env.storage ?? null;
  state.media = env.media ?? null;
  state.choice = readThemeChoice(state.storage);
  state.onChange = () => {
    if (state.choice === 'system') applyCurrent();
  };
  state.media?.addEventListener?.('change', state.onChange);
  applyCurrent();
  return state.choice;
}

/** @returns {'system' | 'light' | 'dark'} the stored choice */
export function getThemeChoice() {
  return state.choice;
}

/**
 * Stores and applies a choice.
 * @param {string} choice
 * @returns {'system' | 'light' | 'dark'}
 */
export function setThemeChoice(choice) {
  state.choice = writeThemeChoice(state.storage, choice);
  applyCurrent();
  return state.choice;
}

/**
 * A button that cycles system → light → dark. The label comes from the caller so that
 * the text follows the page language.
 * @param {Document} doc
 * @param {(choice: string) => string} labelFor
 * @returns {HTMLButtonElement}
 */
export function themeToggleElement(doc, labelFor) {
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'theme-toggle';
  const show = () => {
    const text = labelFor(state.choice);
    button.textContent = text;
    button.setAttribute('aria-label', text);
    button.title = text;
  };
  button.addEventListener('click', () => {
    setThemeChoice(nextThemeChoice(state.choice));
    show();
  });
  show();
  return button;
}

/**
 * Page registry. A page is `{ id, route, title, right, mount(container, ctx) }`.
 * `route` is the last segment of the hash (for example `map`), `right` is the
 * right needed on the graveyard, and `mount` returns an optional cleanup
 * function. Pages are registered at the bottom of this file; a new page adds
 * one `registerPage` line here and its module under `pages/`.
 */

import { editorPage } from './pages/editor.js';
import { versionsPage } from './pages/versions.js';
import { gravePages } from './pages/graves.js';
import { requestsPage } from './requests/index.js';
import { tdmPage } from './pages/tdm.js';
import { mcpPage } from './pages/mcp.js';
import { rightsPage } from './pages/rights.js';
import { aiMappingPage } from './pages/aiMapping.js';

/**
 * @typedef {{
 *   id: string,
 *   route: string,
 *   title: string,
 *   right: string,
 *   mount: (container: HTMLElement, ctx: PageContext) => void | (() => void)
 * }} PageDef
 * @typedef {{
 *   tenant: string,
 *   graveyard: string,
 *   rights: string[],
 *   api: typeof import('./api.js').api,
 *   navigate: (hash: string) => void,
 *   signal: AbortSignal
 * }} PageContext
 */

/** @type {PageDef[]} */
const pages = [];

/** @param {PageDef} def */
export function registerPage(def) {
  if (pages.some((p) => p.id === def.id || p.route === def.route)) {
    throw new Error(`page already registered: ${def.id}`);
  }
  pages.push(def);
}

/** @returns {PageDef[]} */
export function listPages() {
  return [...pages];
}

/** @param {string} route @returns {PageDef | undefined} */
export function findPageByRoute(route) {
  return pages.find((p) => p.route === route);
}

registerPage(editorPage);
registerPage(versionsPage);
for (const page of gravePages) registerPage(page);
registerPage(requestsPage);
registerPage(tdmPage);
registerPage(mcpPage);
registerPage(rightsPage);
registerPage(aiMappingPage);

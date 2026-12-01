/**
 * Admin app boot: loads the signed-in user, draws the navigation and routes
 * the hash to the graveyard picker or to a registered page.
 */

import { api, ApiError, mapPath } from './api.js';
import { t } from '../shared/i18n/index.js';
import { bootLang, langSwitchElement } from '../shared/langSwitch.js';
import { parseRoute, pageHash } from './router.js';
import { findPageByRoute, listPages } from './pages.js';

const app = document.getElementById('app');
let me = null;
/** @type {(() => void) | null} */
let cleanup = null;
let routeController = null;

async function boot() {
  bootLang();
  app.textContent = t('loading');
  try {
    me = await api('me');
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      showLogin();
      return;
    }
    app.textContent = t('loadFailed');
    return;
  }
  window.addEventListener('hashchange', route);
  route();
}

function showLogin() {
  const link = document.createElement('a');
  link.href = '../auth/login';
  link.textContent = t('signIn');
  app.replaceChildren(link);
}

function graveyardRights(tenantSlug, graveyardSlug) {
  const tenant = me.tenants.find((x) => x.slug === tenantSlug);
  const g = tenant?.graveyards.find((x) => x.slug === graveyardSlug);
  return g ? g.rights : [];
}

function navigate(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

function renderNav(tenantSlug, graveyardSlug, activeRoute) {
  const nav = document.createElement('nav');
  nav.className = 'topnav';
  const home = document.createElement('a');
  home.href = '#/';
  home.textContent = t('pickGraveyard');
  nav.append(home);
  const rights = graveyardRights(tenantSlug, graveyardSlug);
  for (const page of listPages()) {
    if (!rights.includes(page.right) && !rights.includes('admin')) continue;
    const a = document.createElement('a');
    a.href = pageHash(tenantSlug, graveyardSlug, page.route);
    a.textContent = page.title;
    if (page.route === activeRoute) a.setAttribute('aria-current', 'page');
    nav.append(a);
  }
  return nav;
}

function renderHeader() {
  const header = document.createElement('header');
  header.className = 'appbar';
  const title = document.createElement('strong');
  title.textContent = t('appTitle');
  const who = document.createElement('span');
  who.textContent = me?.user?.name ?? '';
  header.append(title, who, langSwitchElement(document));
  return header;
}

function route() {
  cleanup?.();
  cleanup = null;
  routeController?.abort();
  routeController = new AbortController();
  const r = parseRoute(location.hash);
  if (r.name === 'home') {
    renderHome();
    return;
  }
  const page = findPageByRoute(r.page);
  const rights = graveyardRights(r.tenant, r.graveyard);
  app.replaceChildren(renderHeader());
  app.append(renderNav(r.tenant, r.graveyard, r.page));
  const container = document.createElement('div');
  container.className = 'page';
  app.append(container);
  if (!page || !(rights.includes(page.right) || rights.includes('admin'))) {
    container.textContent = t('noGraveyards');
    return;
  }
  const result = page.mount(container, {
    tenant: r.tenant,
    graveyard: r.graveyard,
    rights,
    api,
    navigate,
    signal: routeController.signal,
  });
  cleanup = typeof result === 'function' ? result : null;
}

function renderHome() {
  app.replaceChildren(renderHeader());
  const box = document.createElement('section');
  box.className = 'page picker';
  const h = document.createElement('h2');
  h.textContent = t('pickGraveyard');
  box.append(h);
  let any = false;
  for (const tenant of me.tenants) {
    for (const g of tenant.graveyards) {
      any = true;
      const a = document.createElement('a');
      a.className = 'card';
      a.href = pageHash(tenant.slug, g.slug, 'map');
      a.textContent = `${g.name} (${tenant.name})`;
      box.append(a);
    }
  }
  if (!any)
    box.append(Object.assign(document.createElement('p'), { textContent: t('noGraveyards') }));
  app.append(box);
}

// Keep mapPath referenced for pages that import it from here in future.
void mapPath;

boot();

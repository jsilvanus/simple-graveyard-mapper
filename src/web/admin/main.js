/**
 * Admin app boot: loads the signed-in user, draws the navigation and routes
 * the hash to the graveyard picker or to a registered page.
 */

import { api, ApiError, mapPath } from './api.js';
import { t } from '../shared/i18n/index.js';
import { bootLang, langSwitchElement } from '../shared/langSwitch.js';
import { parseRoute, pageHash, platformTenantsHash, tenantManageHash } from './router.js';
import { findPageByRoute, listPages } from './pages.js';
import { mountPlatformTenants } from './pages/platformTenants.js';
import { mountTenantManage } from './pages/tenantManage.js';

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
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  header.append(title, who);
  if (me?.platformAdmin) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = t('roles.platformAdmin');
    header.append(badge);
  }
  header.append(spacer, langSwitchElement(document));
  if (me?.user) {
    const logoutForm = document.createElement('form');
    logoutForm.method = 'post';
    logoutForm.action = '../auth/logout';
    const logoutBtn = document.createElement('button');
    logoutBtn.type = 'submit';
    logoutBtn.textContent = t('signOut');
    logoutForm.append(logoutBtn);
    header.append(logoutForm);
  }
  return header;
}

async function refreshMe() {
  me = await api('me');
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
  if (r.name === 'platformTenants') {
    app.replaceChildren(renderHeader());
    const nav = document.createElement('nav');
    nav.className = 'topnav';
    const home = document.createElement('a');
    home.href = '#/';
    home.textContent = t('pickGraveyard');
    nav.append(home);
    app.append(nav);
    const container = document.createElement('div');
    container.className = 'page';
    app.append(container);
    if (!me.platformAdmin) {
      container.textContent = t('noGraveyards');
      return;
    }
    mountPlatformTenants(container, {
      api,
      oidcPrefix: me.oidcPrefix ?? 'parish/',
      signal: routeController.signal,
    });
    return;
  }
  if (r.name === 'tenantManage') {
    const tenant = me.tenants.find((x) => x.slug === r.tenant);
    app.replaceChildren(renderHeader());
    const nav = document.createElement('nav');
    nav.className = 'topnav';
    const home = document.createElement('a');
    home.href = '#/';
    home.textContent = t('pickGraveyard');
    nav.append(home);
    app.append(nav);
    const container = document.createElement('div');
    container.className = 'page';
    app.append(container);
    if (!tenant || !tenant.rights.includes('admin')) {
      container.textContent = t('noGraveyards');
      return;
    }
    mountTenantManage(container, {
      tenant: tenant.slug,
      tenantName: tenant.name,
      oidcPrefix: me.oidcPrefix ?? 'parish/',
      api,
      onGraveyardsChanged: refreshMe,
      signal: routeController.signal,
    });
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
    oidcPrefix: me.oidcPrefix ?? 'parish/',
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
  if (me.platformAdmin) {
    const platformTitle = document.createElement('h2');
    platformTitle.textContent = t('platform.title');
    const platformLink = document.createElement('a');
    platformLink.className = 'card';
    platformLink.href = platformTenantsHash();
    platformLink.textContent = t('platform.tenantsLink');
    box.append(platformTitle, platformLink);
  }
  const h = document.createElement('h2');
  h.textContent = t('pickGraveyard');
  box.append(h);
  let anyTenant = false;
  for (const tenant of me.tenants) {
    anyTenant = true;
    const tenantGroup = document.createElement('div');
    tenantGroup.className = 'tenant-group';
    const tenantHeading = document.createElement('div');
    tenantHeading.className = 'tenant-heading';
    const title = document.createElement('h3');
    title.textContent = `${tenant.name} (${tenant.slug})`;
    tenantHeading.append(title);
    if (tenant.rights.includes('admin')) {
      const manageLink = document.createElement('a');
      manageLink.href = tenantManageHash(tenant.slug);
      manageLink.textContent = t('tenant.manageLink');
      tenantHeading.append(manageLink);
    }
    tenantGroup.append(tenantHeading);
    for (const g of tenant.graveyards) {
      const a = document.createElement('a');
      a.className = 'card';
      a.href = pageHash(tenant.slug, g.slug, 'map');
      a.textContent = `${g.name} (${g.rights.join(', ')})`;
      tenantGroup.append(a);
    }
    if (tenant.graveyards.length === 0) {
      const empty = document.createElement('p');
      empty.textContent = t('noGraveyards');
      tenantGroup.append(empty);
    }
    box.append(tenantGroup);
  }
  if (!anyTenant && !me.platformAdmin)
    box.append(Object.assign(document.createElement('p'), { textContent: t('noGraveyards') }));
  app.append(box);
}

// Keep mapPath referenced for pages that import it from here in future.
void mapPath;

boot();

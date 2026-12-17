import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api.js';
import { getLang, t } from '../shared/i18n/index.js';
import { pageHash, parseRoute, platformTenantsHash, tenantManageHash } from './router.js';
import { findPageByRoute, listPages } from './pages.js';
import { Header } from './components/Header.jsx';
import { LegacyPageHost } from './components/LegacyPageHost.jsx';
import { PlatformTenantsPage } from './components/PlatformTenantsPage.jsx';
import { TenantManagePage } from './components/TenantManagePage.jsx';
import { RightsPage } from './components/RightsPage.jsx';

export function App() {
  const [me, setMe] = useState(null);
  const [status, setStatus] = useState('loading');
  const [lang, setLangState] = useState(() => getLang());
  const [hash, setHash] = useState(() => window.location.hash);
  const [uiHidden, setUiHidden] = useState(false);

  const loadMe = useCallback(async () => {
    try {
      const data = await api('me');
      setMe(data);
      setStatus('ready');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setStatus('unauth');
      } else {
        setStatus('error');
      }
    }
  }, []);

  useEffect(() => {
    loadMe();
    const onHash = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [loadMe]);

  const navigate = useCallback((nextHash) => {
    if (window.location.hash === nextHash) {
      setHash(nextHash);
    } else {
      window.location.hash = nextHash;
    }
  }, []);

  if (status === 'loading') return <p className="page">{t('loading')}</p>;
  if (status === 'unauth') {
    return (
      <div className="page">
        <a href="../auth/login">{t('signIn')}</a>
      </div>
    );
  }
  if (status === 'error' || !me) return <p className="page">{t('loadFailed')}</p>;

  const r = parseRoute(hash);
  const oidcPrefix = me.oidcPrefix ?? 'parish/';

  const graveyardRights = (tenantSlug, graveyardSlug) => {
    const tenant = me.tenants.find((x) => x.slug === tenantSlug);
    const g = tenant?.graveyards.find((x) => x.slug === graveyardSlug);
    return g ? g.rights : [];
  };

  let content = null;
  let nav = null;

  if (r.name === 'home') {
    content = (
      <section className="page picker">
        {me.platformAdmin && (
          <>
            <h2>{t('platform.title')}</h2>
            <a className="card" href={platformTenantsHash()}>
              {t('platform.tenantsLink')}
            </a>
          </>
        )}
        <h2>{t('pickGraveyard')}</h2>
        {me.tenants.map((tenant) => (
          <div key={tenant.slug} className="tenant-group">
            <div className="tenant-heading">
              <h3>{`${tenant.name} (${tenant.slug})`}</h3>
              {tenant.rights.includes('admin') && (
                <a href={tenantManageHash(tenant.slug)}>{t('tenant.manageLink')}</a>
              )}
            </div>
            {tenant.graveyards.length === 0 ? (
              <p>{t('noGraveyards')}</p>
            ) : (
              tenant.graveyards.map((g) => (
                <a key={g.slug} className="card" href={pageHash(tenant.slug, g.slug, 'map')}>
                  {`${g.name} (${g.rights.join(', ')})`}
                </a>
              ))
            )}
          </div>
        ))}
        {me.tenants.length === 0 && !me.platformAdmin && <p>{t('noGraveyards')}</p>}
      </section>
    );
  } else if (r.name === 'platformTenants') {
    nav = (
      <nav className="topnav">
        <a href="#/">{t('pickGraveyard')}</a>
      </nav>
    );
    content = me.platformAdmin ? (
      <PlatformTenantsPage oidcPrefix={oidcPrefix} />
    ) : (
      <div className="page">{t('noGraveyards')}</div>
    );
  } else if (r.name === 'tenantManage') {
    const tenant = me.tenants.find((x) => x.slug === r.tenant);
    nav = (
      <nav className="topnav">
        <a href="#/">{t('pickGraveyard')}</a>
      </nav>
    );
    content =
      tenant && tenant.rights.includes('admin') ? (
        <TenantManagePage
          tenant={tenant.slug}
          tenantName={tenant.name}
          oidcPrefix={oidcPrefix}
          onGraveyardsChanged={loadMe}
        />
      ) : (
        <div className="page">{t('noGraveyards')}</div>
      );
  } else {
    const page = findPageByRoute(r.page);
    const rights = graveyardRights(r.tenant, r.graveyard);
    nav = (
      <nav className="topnav">
        <a href="#/">{t('pickGraveyard')}</a>
        {listPages().map((p) => {
          if (!rights.includes(p.right) && !rights.includes('admin')) return null;
          return (
            <a
              key={p.id}
              href={pageHash(r.tenant, r.graveyard, p.route)}
              aria-current={p.route === r.page ? 'page' : undefined}
            >
              {p.title}
            </a>
          );
        })}
      </nav>
    );

    if (!page || !(rights.includes(page.right) || rights.includes('admin'))) {
      content = <div className="page">{t('noGraveyards')}</div>;
    } else if (r.page === 'rights') {
      content = (
        <RightsPage
          tenant={r.tenant}
          graveyard={r.graveyard}
          rights={rights}
          oidcPrefix={oidcPrefix}
        />
      );
    } else {
      content = (
        <LegacyPageHost
          page={page}
          ctx={{
            tenant: r.tenant,
            graveyard: r.graveyard,
            rights,
            oidcPrefix,
            api,
            navigate,
            lang,
            user: me.user,
          }}
        />
      );
    }
  }

  return (
    <div className={uiHidden ? 'admin-shell ui-hidden' : 'admin-shell'}>
      <Header
        me={me}
        lang={lang}
        onLangChange={setLangState}
        uiHidden={uiHidden}
        onUiToggle={() => setUiHidden(!uiHidden)}
      />
      {!uiHidden && nav}
      {content}
    </div>
  );
}

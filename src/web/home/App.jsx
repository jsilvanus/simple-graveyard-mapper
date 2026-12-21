import { useEffect, useState } from 'react';
import { ApiError, requestJson } from '../shared/api.js';
import { getLang, setLang, SUPPORTED, t } from '../shared/i18n/index.js';
import { LANG_NAMES } from '../shared/langSwitch.js';
import { getThemeChoice, nextThemeChoice, setThemeChoice } from '../shared/theme.js';

const NAME_MIN = 3;

export function App() {
  const [lang, setCurrentLang] = useState(() => getLang());
  const [theme, setTheme] = useState(getThemeChoice);
  const [tenants, setTenants] = useState([]);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const [selected, setSelected] = useState('');
  const [name, setName] = useState('');
  const [birth, setBirth] = useState('');
  const [death, setDeath] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [results, setResults] = useState(null);
  const [gateTenant, setGateTenant] = useState('');
  const [gatePassword, setGatePassword] = useState('');
  const [gateError, setGateError] = useState('');
  const [unlocking, setUnlocking] = useState(false);

  useEffect(() => {
    let active = true;
    requestJson('api/public/catalog')
      .then((data) => {
        if (!active) return;
        const list = data.tenants ?? [];
        setTenants(list);
        const firstTenant = list[0];
        const firstGraveyard = firstTenant?.graveyards?.[0];
        if (firstTenant && firstGraveyard) {
          setSelected(`${firstTenant.slug}/${firstGraveyard.slug}`);
        }
      })
      .catch(() => {
        if (active) setCatalogError(t('search.failed'));
      })
      .finally(() => {
        if (active) setLoadingCatalog(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const changeLang = (nextLang) => {
    setLang(nextLang);
    setCurrentLang(nextLang);
  };

  const [tenantSlug, graveyardSlug] = selected ? selected.split('/') : ['', ''];

  async function handleSearch(event) {
    event.preventDefault();
    setSearchError('');
    const trimmed = name.trim();
    if (trimmed.length < NAME_MIN) {
      setSearchError(t('search.tooShort'));
      return;
    }
    if (!tenantSlug || !graveyardSlug) return;

    setSearching(true);
    try {
      const params = new URLSearchParams({ q: trimmed });
      if (birth.trim()) params.set('birth', birth.trim());
      if (death.trim()) params.set('death', death.trim());
      const url = `api/public/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(graveyardSlug)}/graves/search?${params.toString()}`;
      const data = await requestJson(url);
      setResults(data.items ?? []);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && err.data?.gateRequired) {
        setGateTenant(tenantSlug);
        setGateError('');
      } else {
        setSearchError(t('search.failed'));
      }
    } finally {
      setSearching(false);
    }
  }

  async function handleUnlock(event) {
    event.preventDefault();
    if (!gateTenant) return;
    setUnlocking(true);
    setGateError('');
    try {
      await requestJson(`api/public/${encodeURIComponent(gateTenant)}/gate`, {
        method: 'POST',
        body: { password: gatePassword },
      });
      setGateTenant('');
      setGatePassword('');
    } catch (err) {
      setGateError(
        err instanceof ApiError && err.status === 429
          ? t('gate.tooManyAttempts')
          : t('gate.invalidPassword'),
      );
    } finally {
      setUnlocking(false);
    }
  }

  function handleClear() {
    setName('');
    setBirth('');
    setDeath('');
    setSearchError('');
    setResults(null);
  }

  const mapHref =
    tenantSlug && graveyardSlug
      ? `s/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(graveyardSlug)}`
      : null;

  return (
    <div className="home-shell" data-lang={lang}>
      <header className="home-header">
        <div>
          <h1>{t('search.title')}</h1>
          <p className="home-subtitle">{t('home.subtitle')}</p>
        </div>
        <div className="lang-group">
          <button
            type="button"
            className="theme-toggle"
            onClick={() => setTheme(setThemeChoice(nextThemeChoice(theme)))}
            aria-label={`${t('theme.label')}: ${t(`theme.${theme}`)}`}
            title={`${t('theme.label')}: ${t(`theme.${theme}`)}`}
          >
            {`${t('theme.label')}: ${t(`theme.${theme}`)}`}
          </button>
        </div>
        <div className="lang-group" role="group" aria-label="Language">
          {SUPPORTED.map((code) => (
            <button
              key={code}
              type="button"
              aria-pressed={lang === code}
              onClick={() => changeLang(code)}
            >
              {LANG_NAMES[code] ?? code.toUpperCase()}
            </button>
          ))}
        </div>
      </header>

      <main>
        {loadingCatalog ? (
          <p className="status-line">{t('loading')}</p>
        ) : catalogError ? (
          <p className="status-line error">{catalogError}</p>
        ) : tenants.length === 0 ? (
          <p className="status-line">{t('home.noPublished')}</p>
        ) : (
          <>
            <section className="search-card">
              <form className="search-form" role="search" onSubmit={handleSearch}>
                <label>
                  {t('home.selectGraveyard')}
                  <select
                    value={selected}
                    onChange={(e) => {
                      setSelected(e.target.value);
                      setResults(null);
                      setGateTenant('');
                      setGateError('');
                    }}
                  >
                    {tenants.map((tenant) =>
                      tenants.length > 1 ? (
                        <optgroup key={tenant.slug} label={tenant.name}>
                          {tenant.graveyards.map((g) => (
                            <option
                              key={`${tenant.slug}/${g.slug}`}
                              value={`${tenant.slug}/${g.slug}`}
                            >
                              {g.name}
                            </option>
                          ))}
                        </optgroup>
                      ) : (
                        tenant.graveyards.map((g) => (
                          <option
                            key={`${tenant.slug}/${g.slug}`}
                            value={`${tenant.slug}/${g.slug}`}
                          >
                            {g.name}
                          </option>
                        ))
                      ),
                    )}
                  </select>
                </label>

                <label>
                  {t('search.name')}
                  <input
                    type="search"
                    value={name}
                    minLength={NAME_MIN}
                    required
                    autoComplete="off"
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>

                <div className="search-row">
                  <label>
                    {t('search.birth')}
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder={t('search.dateHint')}
                      value={birth}
                      autoComplete="off"
                      onChange={(e) => setBirth(e.target.value)}
                    />
                  </label>
                  <label>
                    {t('search.death')}
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder={t('search.dateHint')}
                      value={death}
                      autoComplete="off"
                      onChange={(e) => setDeath(e.target.value)}
                    />
                  </label>
                </div>

                <div className="search-actions">
                  <button type="submit" className="btn-primary" disabled={searching}>
                    {searching ? t('search.loading') : t('search.submit')}
                  </button>
                  <button type="button" className="btn-secondary" onClick={handleClear}>
                    {t('search.clear')}
                  </button>
                  {mapHref && (
                    <a className="map-link" href={mapHref}>
                      {t('home.openMap')}
                    </a>
                  )}
                </div>
              </form>
            </section>

            {gateTenant && (
              <section className="search-card">
                <form className="search-form" onSubmit={handleUnlock}>
                  <p>{t('gate.tenantSubtitle')}</p>
                  <label>
                    {t('gate.passwordLabel')}
                    <input
                      type="password"
                      value={gatePassword}
                      required
                      onChange={(e) => setGatePassword(e.target.value)}
                    />
                  </label>
                  <div className="search-actions">
                    <button type="submit" className="btn-primary" disabled={unlocking}>
                      {t('gate.submit')}
                    </button>
                  </div>
                  {gateError && (
                    <p className="status-line error" role="alert">
                      {gateError}
                    </p>
                  )}
                </form>
              </section>
            )}

            {searchError && (
              <p className="status-line error" role="status">
                {searchError}
              </p>
            )}

            {results !== null && !searchError && (
              <section aria-live="polite">
                <p className="status-line">
                  {results.length === 0
                    ? t('search.noResults')
                    : t('search.count', { n: results.length })}
                </p>
                {results.length > 0 && (
                  <ol className="results-list">
                    {results.map((item, idx) => {
                      const dates = [item.birth, item.death].filter(Boolean).join(' – ');
                      const href = `${mapHref}?code=${encodeURIComponent(item.grave_code ?? '')}`;
                      return (
                        <li key={`${item.grave_code ?? 'g'}-${idx}`} className="result-item">
                          <a className="result-link" href={href}>
                            <span className="result-name">{item.name}</span>
                            <span className="result-meta">
                              {[dates, item.grave_code].filter(Boolean).join(' · ')}
                            </span>
                          </a>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </section>
            )}
          </>
        )}
      </main>

      <footer className="home-footer">
        <a href="admin/">{t('home.adminLink')}</a>
      </footer>
    </div>
  );
}

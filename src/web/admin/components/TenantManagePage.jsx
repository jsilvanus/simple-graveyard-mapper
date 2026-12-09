import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api.js';
import { t } from '../../shared/i18n/index.js';
import { pageHash } from '../router.js';

function GraveyardRow({ tenant, graveyard, onSave, onDelete }) {
  const [name, setName] = useState(graveyard.name);
  const [sort, setSort] = useState(String(graveyard.sort ?? 0));

  useEffect(() => {
    setName(graveyard.name);
    setSort(String(graveyard.sort ?? 0));
  }, [graveyard.name, graveyard.sort]);

  return (
    <tr>
      <td>
        <code>{graveyard.slug}</code>
      </td>
      <td>
        <input type="text" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
      </td>
      <td>
        <input
          type="number"
          value={sort}
          min={-10000}
          max={10000}
          onChange={(e) => setSort(e.target.value)}
        />
      </td>
      <td className="actions-cell">
        <a href={pageHash(tenant, graveyard.slug, 'map')}>{t('tenant.openMap')}</a>
        <a href={pageHash(tenant, graveyard.slug, 'rights')}>{t('nav.rights')}</a>
        <button
          type="button"
          onClick={() => onSave(graveyard.slug, name.trim(), Number(sort || 0))}
        >
          {t('platform.save')}
        </button>
        <button type="button" className="danger" onClick={() => onDelete(graveyard)}>
          {t('tenant.delete')}
        </button>
      </td>
    </tr>
  );
}

export function TenantManagePage({
  tenant,
  tenantName,
  oidcPrefix = 'parish/',
  onGraveyardsChanged,
}) {
  const tenantPath = `t/${encodeURIComponent(tenant)}`;
  const [graveyards, setGraveyards] = useState([]);
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [sort, setSort] = useState('0');
  const [message, setMessage] = useState('');
  const [gatePasswordSet, setGatePasswordSet] = useState(false);
  const [gateAllowEmbed, setGateAllowEmbed] = useState(true);
  const [gateNewPassword, setGateNewPassword] = useState('');
  const [gateMessage, setGateMessage] = useState('');

  const load = useCallback(async () => {
    try {
      const [data, gateData] = await Promise.all([
        api(`${tenantPath}/graveyards`),
        api(`${tenantPath}/gate`),
      ]);
      setGraveyards(data.graveyards ?? []);
      setGatePasswordSet(Boolean(gateData?.gate?.passwordSet));
      setGateAllowEmbed(gateData?.gate?.allowEmbed !== false);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : t('loadFailed'));
    }
  }, [tenantPath]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreate(event) {
    event.preventDefault();
    setMessage('');
    try {
      await api(`${tenantPath}/graveyards`, {
        method: 'POST',
        body: { slug: slug.trim(), name: name.trim(), sort: Number(sort || 0) },
      });
      setSlug('');
      setName('');
      setSort('0');
      setMessage(t('tenant.graveyardCreated'));
      await onGraveyardsChanged?.();
      await load();
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : t('error'));
    }
  }

  async function handleSave(graveyardSlug, nextName, nextSort) {
    setMessage('');
    try {
      await api(`${tenantPath}/graveyards/${encodeURIComponent(graveyardSlug)}`, {
        method: 'PATCH',
        body: { name: nextName, sort: nextSort },
      });
      setMessage(t('tenant.graveyardUpdated'));
      await onGraveyardsChanged?.();
      await load();
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : t('error'));
    }
  }

  async function handleDelete(g) {
    if (!window.confirm(t('tenant.deleteConfirm', { name: g.name }))) return;
    setMessage('');
    try {
      await api(`${tenantPath}/graveyards/${encodeURIComponent(g.slug)}`, { method: 'DELETE' });
      setMessage(t('tenant.graveyardDeleted'));
      await onGraveyardsChanged?.();
      await load();
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : t('error'));
    }
  }

  async function handleSaveGate(event) {
    event.preventDefault();
    setGateMessage('');
    try {
      const body = { allowEmbed: gateAllowEmbed };
      if (gateNewPassword.trim() !== '') {
        body.password = gateNewPassword.trim();
      }
      const res = await api(`${tenantPath}/gate`, { method: 'PUT', body });
      setGatePasswordSet(Boolean(res?.gate?.passwordSet));
      setGateAllowEmbed(res?.gate?.allowEmbed !== false);
      setGateNewPassword('');
      setGateMessage(t('gate.saved'));
    } catch (err) {
      setGateMessage(err instanceof ApiError ? err.message : t('error'));
    }
  }

  async function handleClearGatePassword() {
    setGateMessage('');
    try {
      const res = await api(`${tenantPath}/gate`, {
        method: 'PUT',
        body: { password: null, allowEmbed: gateAllowEmbed },
      });
      setGatePasswordSet(Boolean(res?.gate?.passwordSet));
      setGateAllowEmbed(res?.gate?.allowEmbed !== false);
      setGateNewPassword('');
      setGateMessage(t('gate.saved'));
    } catch (err) {
      setGateMessage(err instanceof ApiError ? err.message : t('error'));
    }
  }

  return (
    <div className="page">
      <section className="admin-manage">
        <h2>{t('tenant.manageTitle', { tenant: tenantName || tenant })}</h2>
        <form className="admin-form-inline" onSubmit={handleCreate}>
          <label>
            {t('tenant.graveyardSlug')}
            <input
              type="text"
              name="slug"
              required
              pattern="^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$"
              maxLength={63}
              placeholder="vanha-hautausmaa"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
            />
          </label>
          <label>
            {t('tenant.graveyardName')}
            <input
              type="text"
              name="name"
              required
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            {t('tenant.graveyardSort')}
            <input
              type="number"
              name="sort"
              min={-10000}
              max={10000}
              value={sort}
              onChange={(e) => setSort(e.target.value)}
            />
          </label>
          <button type="submit" className="primary">
            {t('tenant.createGraveyard')}
          </button>
        </form>

        {message && <p role="status">{message}</p>}

        <div className="admin-table-host">
          {graveyards.length === 0 ? (
            <p>{t('noGraveyards')}</p>
          ) : (
            <table className="admin-table">
              <thead>
                <tr>
                  <th>{t('tenant.graveyardSlug')}</th>
                  <th>{t('tenant.graveyardName')}</th>
                  <th>{t('tenant.graveyardSort')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {graveyards.map((g) => (
                  <GraveyardRow
                    key={g.slug}
                    tenant={tenant}
                    graveyard={g}
                    onSave={handleSave}
                    onDelete={handleDelete}
                  />
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="oidc-box">
          <h3>{t('gate.adminTitle')}</h3>
          <p>{t('gate.adminHint')}</p>
          <p>{gatePasswordSet ? t('gate.passwordStatusSet') : t('gate.passwordStatusUnset')}</p>
          <form className="admin-form-inline" onSubmit={handleSaveGate}>
            <label>
              {t('gate.newPassword')}
              <input
                type="password"
                maxLength={200}
                value={gateNewPassword}
                onChange={(e) => setGateNewPassword(e.target.value)}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={gateAllowEmbed}
                onChange={(e) => setGateAllowEmbed(e.target.checked)}
              />{' '}
              {t('gate.allowEmbed')}
            </label>
            <button type="submit">{t('gate.save')}</button>
            {gatePasswordSet && (
              <button type="button" className="danger" onClick={handleClearGatePassword}>
                {t('gate.clearPassword')}
              </button>
            )}
          </form>
          {gateMessage && <p role="status">{gateMessage}</p>}
        </div>

        <div className="oidc-box">
          <h3>{t('tenant.oidcTitle')}</h3>
          <p>{t('tenant.oidcHint')}</p>
          <ul className="oidc-list">
            <li>
              <code>{`${oidcPrefix}${tenant}/sigma-admin`}</code> — {t('roles.tenantAdmin')}
            </li>
            <li>
              <code>{`${oidcPrefix}${tenant}/sigma-map`}</code> — {t('roles.mapper')}
            </li>
            <li>
              <code>{`${oidcPrefix}${tenant}/sigma-graves`}</code>,{' '}
              <code>{`${oidcPrefix}${tenant}/sigma-import`}</code>,{' '}
              <code>{`${oidcPrefix}${tenant}/sigma-requests`}</code>,{' '}
              <code>{`${oidcPrefix}${tenant}/sigma-view`}</code>
            </li>
            <li>
              <code>{`${oidcPrefix}${tenant}/sigma-<graveyard-slug>:<right>`}</code>
            </li>
          </ul>
        </div>
      </section>
    </div>
  );
}

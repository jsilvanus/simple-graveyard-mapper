import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api.js';
import { t } from '../../shared/i18n/index.js';

const formatDate = (value) => (value ? new Date(value).toLocaleDateString('fi-FI') : '–');

function TenantRow({ tenant, onSave }) {
  const [name, setName] = useState(tenant.name);

  useEffect(() => {
    setName(tenant.name);
  }, [tenant.name]);

  return (
    <tr>
      <td>
        <code>{tenant.slug}</code>
      </td>
      <td>
        <input
          type="text"
          value={name}
          maxLength={200}
          onChange={(e) => setName(e.target.value)}
        />
      </td>
      <td>{formatDate(tenant.created_at)}</td>
      <td>
        <button
          type="button"
          onClick={() => {
            const trimmed = name.trim();
            if (trimmed) onSave(tenant.slug, trimmed);
          }}
        >
          {t('platform.save')}
        </button>
      </td>
    </tr>
  );
}

export function PlatformTenantsPage({ oidcPrefix = 'parish/' }) {
  const [tenants, setTenants] = useState([]);
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await api('tenants');
      setTenants(data.tenants ?? []);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : t('loadFailed'));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreate(event) {
    event.preventDefault();
    setMessage('');
    try {
      await api('tenants', {
        method: 'POST',
        body: { slug: slug.trim(), name: name.trim() },
      });
      setSlug('');
      setName('');
      setMessage(t('platform.created'));
      await load();
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : t('error'));
    }
  }

  async function handleRename(tenantSlug, nextName) {
    setMessage('');
    try {
      await api(`tenants/${encodeURIComponent(tenantSlug)}`, {
        method: 'PATCH',
        body: { name: nextName },
      });
      setMessage(t('platform.updated'));
      await load();
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : t('error'));
    }
  }

  return (
    <div className="page">
      <section className="admin-manage">
        <h2>{t('platform.tenantsTitle')}</h2>
        <form className="admin-form-inline" onSubmit={handleCreate}>
          <label>
            {t('platform.tenantSlug')}
            <input
              type="text"
              name="slug"
              required
              pattern="^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$"
              maxLength={63}
              placeholder="riihimaki"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
            />
          </label>
          <label>
            {t('platform.tenantName')}
            <input
              type="text"
              name="name"
              required
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <button type="submit" className="primary">
            {t('platform.createTenant')}
          </button>
        </form>

        {message && <p role="status">{message}</p>}

        <div className="admin-table-host">
          {tenants.length === 0 ? (
            <p>{t('platform.noTenants')}</p>
          ) : (
            <table className="admin-table">
              <thead>
                <tr>
                  <th>{t('platform.tenantSlug')}</th>
                  <th>{t('platform.tenantName')}</th>
                  <th>{t('versionCreated')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {tenants.map((tenant) => (
                  <TenantRow key={tenant.slug} tenant={tenant} onSave={handleRename} />
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="oidc-box">
          <p>{t('platform.oidcHint')}</p>
          <ul className="oidc-list">
            <li>
              <code>{`${oidcPrefix}<tenant-slug>/sigma-admin`}</code>
            </li>
            <li>
              <code>{`${oidcPrefix}<tenant-slug>/sigma-map`}</code>
            </li>
            <li>
              <code>{`${oidcPrefix}<tenant-slug>/sigma-<graveyard-slug>:<right>`}</code>
            </li>
          </ul>
        </div>
      </section>
    </div>
  );
}

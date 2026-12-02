import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api.js';
import { t } from '../../shared/i18n/index.js';

const ALL_RIGHTS = ['view', 'map', 'import', 'graves', 'requests', 'admin'];
const formatDate = (value) => (value ? new Date(value).toLocaleDateString('fi-FI') : '–');

export function RightsPage({ tenant, graveyard, rights, oidcPrefix = 'parish/' }) {
  const grantsPath = `t/${encodeURIComponent(tenant)}/g/${encodeURIComponent(graveyard)}/grants`;
  const [grants, setGrants] = useState([]);
  const [userSub, setUserSub] = useState('');
  const [selectedRights, setSelectedRights] = useState([]);
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await api(grantsPath);
      setGrants(data.grants ?? []);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : t('loadFailed'));
    }
  }, [grantsPath]);

  useEffect(() => {
    load();
  }, [load]);

  const toggleRight = (right) => {
    setSelectedRights((prev) =>
      prev.includes(right) ? prev.filter((r) => r !== right) : [...prev, right],
    );
  };

  async function handleSubmit(event) {
    event.preventDefault();
    setMessage('');
    const sub = userSub.trim();
    if (!sub) return;
    if (selectedRights.length === 0) {
      setMessage(t('rights.selectOne'));
      return;
    }
    try {
      await api(`${grantsPath}/${encodeURIComponent(sub)}`, {
        method: 'PUT',
        body: { rights: selectedRights },
      });
      setUserSub('');
      setSelectedRights([]);
      setMessage(t('rights.saved'));
      await load();
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : t('error'));
    }
  }

  async function handleRemove(sub) {
    setMessage('');
    try {
      await api(`${grantsPath}/${encodeURIComponent(sub)}`, { method: 'DELETE' });
      setMessage(t('rights.removed'));
      await load();
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : t('error'));
    }
  }

  return (
    <div className="page">
      <section className="admin-manage">
        <h2>{t('rights.title')}</h2>

        <div className="oidc-box">
          <h3>{t('rights.effectiveTitle')}</h3>
          <div className="badge-row">
            {rights.map((r) => (
              <span key={r} className="badge">
                {r}
              </span>
            ))}
          </div>
        </div>

        <div className="oidc-box">
          <h3>{t('rights.oidcTitle')}</h3>
          <p>{t('rights.oidcHint')}</p>
          <ul className="oidc-list">
            {ALL_RIGHTS.map((r) => (
              <li key={r}>
                <code>{`${oidcPrefix}${tenant}/sigma-${graveyard}:${r}`}</code> —{' '}
                {t(`rights.right.${r}`)}
              </li>
            ))}
          </ul>
        </div>

        <h3>{t('rights.grantsTitle')}</h3>
        <p>{t('rights.grantsHint')}</p>

        <form className="rights-form" onSubmit={handleSubmit}>
          <label>
            {t('rights.userSub')}
            <input
              type="text"
              name="user_sub"
              required
              maxLength={255}
              placeholder="oidc-subject-id"
              value={userSub}
              onChange={(e) => setUserSub(e.target.value)}
            />
          </label>

          <fieldset className="rights-fieldset">
            <legend>{t('rights.rights')}</legend>
            {ALL_RIGHTS.map((r) => (
              <label key={r} className="right-checkbox">
                <input
                  type="checkbox"
                  name="rights"
                  value={r}
                  checked={selectedRights.includes(r)}
                  onChange={() => toggleRight(r)}
                />
                <span>{t(`rights.right.${r}`)}</span>
              </label>
            ))}
          </fieldset>

          <p>
            <button type="submit" className="primary">
              {t('rights.addOrUpdate')}
            </button>
          </p>
        </form>

        {message && <p role="status">{message}</p>}

        <div className="admin-table-host">
          {grants.length === 0 ? (
            <p>{t('rights.none')}</p>
          ) : (
            <table className="admin-table">
              <thead>
                <tr>
                  <th>{t('rights.userSub')}</th>
                  <th>{t('rights.rights')}</th>
                  <th>{t('versionCreated')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {grants.map((grant) => (
                  <tr key={grant.user_sub}>
                    <td>
                      <code>{grant.user_sub}</code>
                    </td>
                    <td>
                      <div className="badge-row">
                        {grant.rights.map((r) => (
                          <span key={r} className="badge">
                            {r}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td>{formatDate(grant.created_at)}</td>
                    <td className="actions-cell">
                      <button
                        type="button"
                        onClick={() => {
                          setUserSub(grant.user_sub);
                          setSelectedRights([...grant.rights]);
                        }}
                      >
                        {t('platform.editName')}
                      </button>
                      <button
                        type="button"
                        className="danger"
                        onClick={() => handleRemove(grant.user_sub)}
                      >
                        {t('rights.remove')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}

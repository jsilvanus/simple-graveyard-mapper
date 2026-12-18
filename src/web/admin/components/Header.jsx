import { setLang, SUPPORTED, t } from '../../shared/i18n/index.js';
import { LANG_NAMES } from '../../shared/langSwitch.js';
import { APP_VERSION } from '../version.js';

export function Header({ me, lang, onLangChange, uiHidden, onUiToggle }) {
  const handleLang = (code) => {
    setLang(code);
    onLangChange(code);
  };

  return (
    <>
      {!uiHidden && (
        <header className="appbar">
          <strong>{t('appTitle')}</strong>
          <small className="version-badge">{APP_VERSION}</small>
          {me?.user?.pictureUrl && (
            <img
              className="header-user-avatar"
              src={me.user.pictureUrl}
              alt=""
              referrerPolicy="no-referrer"
            />
          )}
          <span>{me?.user?.name ?? ''}</span>
          {me?.platformAdmin && <span className="badge">{t('roles.platformAdmin')}</span>}
          <span className="spacer" />
          <div className="lang-switch" role="group" aria-label="Language">
            {SUPPORTED.map((code) => (
              <button
                key={code}
                type="button"
                aria-pressed={lang === code}
                onClick={() => handleLang(code)}
              >
                {LANG_NAMES[code] ?? code.toUpperCase()}
              </button>
            ))}
          </div>
          {me?.user && (
            <form method="post" action="../auth/logout">
              <button type="submit">{t('signOut')}</button>
            </form>
          )}
        </header>
      )}
      <button
        className="ui-toggle-button"
        onClick={onUiToggle}
        aria-label={uiHidden ? 'Show top bars' : 'Hide top bars'}
        title={uiHidden ? 'Show top bars' : 'Hide top bars'}
      >
        {uiHidden ? '▼' : '▲'}
      </button>
    </>
  );
}

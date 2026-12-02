import { setLang, SUPPORTED, t } from '../../shared/i18n/index.js';
import { LANG_NAMES } from '../../shared/langSwitch.js';

export function Header({ me, lang, onLangChange }) {
  const handleLang = (code) => {
    setLang(code);
    onLangChange(code);
  };

  return (
    <header className="appbar">
      <strong>{t('appTitle')}</strong>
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
  );
}

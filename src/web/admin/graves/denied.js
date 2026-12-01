/** Deny list: codes that must never be imported; adding one hides the graves it covers. */
import { t } from '../../shared/i18n/index.js';
import { ApiError } from '../../shared/api.js';
import { parseDenyEntry } from '../../../server/graves/denied.js';
import { gravesApi } from './api.js';
import { clear, h } from './dom.js';

/**
 * @param {HTMLElement} container
 * @param {{ tenant: string, graveyard: string }} ctx
 */
export function mount(container, ctx) {
  const api = gravesApi(ctx);
  const codeHint = h('p', { class: 'deny-hint', 'aria-live': 'polite' });
  const codeInput = h('input', {
    name: 'grave_code',
    required: true,
    placeholder: 'II.12.7.a',
    'aria-describedby': 'deny-help',
    oninput: () => checkCode(),
  });
  const reasonInput = h('input', { name: 'reason', maxlength: '200' });
  const message = h('p', { role: 'status' });
  const tbody = h('tbody');

  container.replaceChildren(
    h('section', {}, [
      h('h2', {}, [t('graves.denied')]),
      h('p', { id: 'deny-help' }, [t('graves.denyHelp')]),
      h(
        'form',
        {
          onsubmit: (e) => {
            e.preventDefault();
            if (checkCode()) add();
          },
        },
        [
          h('label', {}, [t('graves.denyCode'), ' ', codeInput]),
          codeHint,
          ' ',
          h('label', {}, [t('graves.denyReason'), ' ', reasonInput]),
          ' ',
          h('button', { type: 'submit' }, [t('graves.denyAdd')]),
        ],
      ),
      h('table', {}, [
        h('thead', {}, [
          h('tr', {}, [
            h('th', {}, [t('graves.code')]),
            h('th', {}, [t('graves.denyCovers')]),
            h('th', {}, [t('graves.denyReason')]),
            h('th'),
          ]),
        ]),
        tbody,
      ]),
      h('p', {}, [t('graves.denyRemoveNote')]),
      message,
    ]),
  );

  /**
   * Validates the typed entry with the same rule as the server and shows why
   * it is refused, or how it will be stored.
   *
   * @returns {boolean}
   */
  function checkCode() {
    const value = codeInput.value.trim();
    if (value === '') {
      codeInput.setCustomValidity('');
      codeHint.textContent = '';
      return true;
    }
    const parsed = parseDenyEntry(value);
    if (!parsed.ok) {
      const text = t(`graves.denyErr.${parsed.error}`);
      codeInput.setCustomValidity(text);
      codeHint.textContent = text;
      return false;
    }
    codeInput.setCustomValidity('');
    codeHint.textContent =
      parsed.value === value ? '' : t('graves.denyStoredAs', { code: parsed.value });
    return true;
  }

  async function load() {
    clear(tbody);
    try {
      const body = await api.denied({ withCounts: true });
      for (const item of body.denied_codes) tbody.append(row(item));
    } catch (err) {
      message.textContent = failText(err);
    }
  }

  async function add() {
    try {
      const body = await api.addDenied(codeInput.value.trim(), reasonInput.value.trim());
      message.textContent = t('graves.denyHidden', { hidden: body.hidden });
      codeInput.value = '';
      reasonInput.value = '';
      codeHint.textContent = '';
      await load();
    } catch (err) {
      message.textContent = failText(err);
    }
  }

  /** @param {{ grave_code: string, reason: string, covered_count?: number }} item */
  function row(item) {
    return h('tr', {}, [
      h('td', {}, [item.grave_code]),
      h('td', {}, [
        item.covered_count === undefined
          ? ''
          : t('graves.denyCount', { count: item.covered_count }),
      ]),
      h('td', {}, [item.reason]),
      h('td', {}, [
        h(
          'button',
          {
            type: 'button',
            onclick: async () => {
              try {
                await api.removeDenied(item.grave_code);
                await load();
              } catch (err) {
                message.textContent = failText(err);
              }
            },
          },
          [t('graves.denyRemove')],
        ),
      ]),
    ]);
  }

  load();
}

/** @param {unknown} err */
function failText(err) {
  return err instanceof ApiError && err.status === 403
    ? t('graves.forbidden')
    : err instanceof ApiError && err.status === 400
      ? err.error
      : t('graves.generic');
}

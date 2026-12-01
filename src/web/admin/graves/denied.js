/** Deny list: codes that must never be imported; adding one hides its active graves. */
import { t } from '../../shared/i18n/fi.js';
import { ApiError } from '../../shared/api.js';
import { gravesApi } from './api.js';
import { clear, h } from './dom.js';

/**
 * @param {HTMLElement} container
 * @param {{ tenant: string, graveyard: string }} ctx
 */
export function mount(container, ctx) {
  const api = gravesApi(ctx);
  const codeInput = h('input', { name: 'grave_code', required: true, placeholder: 'II.12.7.a' });
  const reasonInput = h('input', { name: 'reason', maxlength: '200' });
  const message = h('p', { role: 'status' });
  const tbody = h('tbody');

  container.replaceChildren(
    h('section', {}, [
      h('h2', {}, [t('graves.denied')]),
      h(
        'form',
        {
          onsubmit: (e) => {
            e.preventDefault();
            add();
          },
        },
        [
          h('label', {}, [t('graves.denyCode'), ' ', codeInput]),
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
            h('th', {}, [t('graves.denyReason')]),
            h('th'),
          ]),
        ]),
        tbody,
      ]),
      message,
    ]),
  );

  async function load() {
    clear(tbody);
    try {
      const body = await api.denied();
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
      await load();
    } catch (err) {
      message.textContent = failText(err);
    }
  }

  /** @param {{ grave_code: string, reason: string }} item */
  function row(item) {
    return h('tr', {}, [
      h('td', {}, [item.grave_code]),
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

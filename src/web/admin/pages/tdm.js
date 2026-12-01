/**
 * "Tietojen käyttö": the tenant's TDM notice settings (P12). Rights holder,
 * notice texts and an optional own policy URL. Visible to tenant admins and
 * platform admins (right "admin"). Every value is plain text; blank means the
 * generic default.
 */
import { t } from '../../shared/i18n/fi.js';
import { ApiError, requestJson } from '../../shared/api.js';
import { renderTdmNotice } from '../../shared/tdmNotice.js';
import { clear, h } from '../graves/dom.js';

/** The editable fields, in form order: [API field, label key, input kind, max length]. */
const FIELDS = [
  ['rights_holder_name', 'tdm.rightsHolderName', 'input', 200],
  ['rights_holder_email', 'tdm.rightsHolderEmail', 'input', 254],
  ['tdm_policy_url', 'tdm.policyUrl', 'input', 2000],
  ['grave_data_notice', 'tdm.noticeText', 'textarea', 1000],
  ['grave_data_request', 'tdm.requestText', 'textarea', 1000],
];

/**
 * @param {HTMLElement} container
 * @param {{ tenant: string }} ctx
 */
export function mount(container, ctx) {
  const url = `../api/admin/t/${encodeURIComponent(ctx.tenant)}/settings`;
  const inputs = /** @type {Record<string, HTMLInputElement | HTMLTextAreaElement>} */ ({});
  const message = h('p', { role: 'status' });
  const preview = h('div', { class: 'tdm-preview' });

  const fields = FIELDS.map(([name, labelKey, kind, max]) => {
    const control =
      kind === 'textarea'
        ? h('textarea', { name, rows: '4', maxlength: String(max) })
        : h('input', { name, type: 'text', maxlength: String(max) });
    inputs[name] = /** @type {HTMLInputElement} */ (control);
    return h('label', { class: 'tdm-field' }, [t(labelKey), control]);
  });

  const save = h('button', { type: 'submit' }, [t('tdm.save')]);
  const form = h('form', { class: 'tdm-form', onsubmit: (e) => submit(e) }, [
    h('p', {}, [t('tdm.settingsHint')]),
    ...fields,
    h('p', {}, [save]),
  ]);

  container.replaceChildren(
    h('section', { class: 'tdm-settings' }, [
      h('h2', {}, [t('tdm.title')]),
      form,
      message,
      h('h3', {}, [t('tdm.preview')]),
      preview,
    ]),
  );

  /** @param {object} settings */
  const fill = (settings) => {
    for (const [name] of FIELDS) inputs[name].value = settings[name] ?? '';
  };

  /** @param {object} notice */
  const showNotice = (notice) => {
    clear(preview);
    preview.append(renderTdmNotice(document, notice));
  };

  /** @param {Event} event */
  async function submit(event) {
    event.preventDefault();
    const body = {};
    for (const [name] of FIELDS) {
      const value = inputs[name].value.trim();
      body[name] = value === '' ? null : value;
    }
    message.textContent = '';
    try {
      const result = await requestJson(url, { method: 'PATCH', body });
      fill(result.settings);
      showNotice(result.notice);
      message.textContent = t('tdm.saved');
    } catch (err) {
      message.textContent =
        err instanceof ApiError && err.status === 400 ? err.message : t('tdm.failed');
    }
  }

  requestJson(url)
    .then((result) => {
      fill(result.settings);
      showNotice(result.notice);
    })
    .catch(() => {
      message.textContent = t('tdm.failed');
    });
}

/** @type {import('../pages.js').PageDef} */
export const tdmPage = {
  id: 'tdm',
  route: 'tdm',
  title: t('tdm.title'),
  right: 'admin',
  mount,
};

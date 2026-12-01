// Owner requests from the public pages (P10): "Pyydä piilottamaan hauta" and
// "Ilmoita virheestä". Each opens an accessible dialog with a honeypot field.
// The server answers 202 with no body; this module shows only a fixed text.
import { ApiError, requestJson } from './api.js';
import { t } from './i18n/index.js';

/**
 * Form values to a request body. Pure, so it can be tested without a DOM.
 *
 * @param {'hide' | 'error'} kind
 * @param {Record<string, string>} values
 * @param {{ graveCode?: string | null, location?: { x: number, y: number } | null }} [context]
 * @returns {Record<string, unknown>}
 */
export function bodyFromValues(kind, values, { graveCode = null, location = null } = {}) {
  const body = { website: values.website ?? '' };
  const trimmed = (key) => (values[key] ?? '').trim();
  if (kind === 'hide') {
    body.grave_code = trimmed('grave_code') || graveCode || '';
    body.reason = trimmed('reason');
    body.contact_email = trimmed('contact_email');
    if (trimmed('contact_phone')) body.contact_phone = trimmed('contact_phone');
    return body;
  }
  const code = trimmed('grave_code') || graveCode;
  if (code) body.grave_code = code;
  if (location) body.location = location;
  body.message = trimmed('message');
  if (trimmed('contact_email')) body.contact_email = trimmed('contact_email');
  return body;
}

/**
 * The Finnish text for a failed submission.
 *
 * @param {unknown} err
 * @returns {string}
 */
export function failureText(err) {
  if (err instanceof ApiError) {
    if (err.status === 429) return t('requests.tooMany');
    if (err.status === 400) return t('requests.invalid');
  }
  return t('requests.failed');
}

/**
 * @param {Document} doc
 * @param {string} tag
 * @param {Record<string, string | boolean>} [attrs]
 * @param {Array<Node | string>} [children]
 */
function make(doc, tag, attrs = {}, children = []) {
  const node = doc.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === true) node.setAttribute(name, '');
    else if (value !== false) node.setAttribute(name, value);
  }
  node.append(...children);
  return node;
}

/** Keeps Tab and Shift+Tab inside the dialog. */
function trapFocus(dialog) {
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const focusable = [
      ...dialog.querySelectorAll('button, input, textarea, select, a[href]'),
    ].filter((el) => !el.disabled && el.tabIndex !== -1 && !el.hidden);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = dialog.ownerDocument.activeElement;
    if (event.shiftKey && (active === first || !dialog.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  });
}

/**
 * Opens a request dialog. It is removed from the page when closed.
 *
 * @param {Document} doc
 * @param {{
 *   kind: 'hide' | 'error',
 *   base: string,
 *   graveCode?: string | null,
 *   location?: { x: number, y: number } | null,
 * }} options base is the public API path of the graveyard (…/api/public/<tenant>/<graveyard>)
 * @returns {{ close: () => void }}
 */
export function openRequestDialog(doc, { kind, base, graveCode = null, location = null }) {
  const opener = doc.activeElement;
  const titleId = `sm-req-title-${kind}`;
  const status = make(doc, 'p', { role: 'status', class: 'sm-req-status' });
  const honeypot = make(doc, 'input', {
    type: 'text',
    name: 'website',
    tabindex: '-1',
    autocomplete: 'off',
    'aria-hidden': 'true',
    style: 'position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden;',
  });
  const submit = make(doc, 'button', { type: 'submit' }, [t('requests.send')]);
  const cancel = make(doc, 'button', { type: 'button' }, [t('requests.cancel')]);
  const form = make(doc, 'form', { class: 'sm-req-form', novalidate: false });
  /** @type {HTMLElement} */
  const dialog = make(doc, 'dialog', { class: 'sm-dialog', 'aria-labelledby': titleId });

  const field = (label, control) => make(doc, 'label', {}, [label, ' ', control]);
  const fieldsFor = () => {
    if (kind === 'hide') {
      const codeInput = make(doc, 'input', {
        name: 'grave_code',
        value: graveCode ?? '',
        readonly: true,
      });
      const reason = make(doc, 'textarea', {
        name: 'reason',
        required: true,
        maxlength: '2000',
        rows: '4',
      });
      const email = make(doc, 'input', {
        name: 'contact_email',
        type: 'email',
        required: true,
        maxlength: '254',
        autocomplete: 'email',
      });
      const phone = make(doc, 'input', {
        name: 'contact_phone',
        type: 'tel',
        maxlength: '30',
        autocomplete: 'tel',
      });
      return [
        make(doc, 'p', {}, [t('requests.hideIntro')]),
        field(t('requests.graveCode'), codeInput),
        field(t('requests.reason'), reason),
        field(t('requests.email'), email),
        field(t('requests.phone'), phone),
      ];
    }
    const codeInput = make(doc, 'input', {
      name: 'grave_code',
      value: graveCode ?? '',
      maxlength: '60',
      placeholder: 'II.12.7.a',
    });
    const message = make(doc, 'textarea', {
      name: 'message',
      required: true,
      maxlength: '2000',
      rows: '4',
    });
    const email = make(doc, 'input', {
      name: 'contact_email',
      type: 'email',
      maxlength: '254',
      autocomplete: 'email',
    });
    const nodes = [
      make(doc, 'p', {}, [t('requests.reportIntro')]),
      field(t('requests.graveCode'), codeInput),
      field(t('requests.message'), message),
      field(t('requests.emailOptional'), email),
    ];
    if (location) {
      nodes.push(
        make(doc, 'p', {}, [
          t('requests.location', { x: Math.round(location.x), y: Math.round(location.y) }),
        ]),
      );
    }
    return nodes;
  };

  form.append(...fieldsFor(), honeypot, make(doc, 'p', {}, [submit, ' ', cancel]), status);
  dialog.append(
    make(doc, 'h2', { id: titleId }, [
      kind === 'hide' ? t('requests.hideTitle') : t('requests.reportTitle'),
    ]),
    form,
  );
  doc.body.append(dialog);

  const close = () => {
    if (typeof dialog.close === 'function') dialog.close();
    dialog.remove();
    if (opener && typeof opener.focus === 'function') opener.focus();
  };

  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  cancel.addEventListener('click', close);
  trapFocus(dialog);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const values = Object.fromEntries(new FormData(form).entries());
    const body = bodyFromValues(kind, values, { graveCode, location });
    submit.disabled = true;
    status.textContent = '';
    try {
      await requestJson(`${base}/${kind === 'hide' ? 'hide-requests' : 'error-reports'}`, {
        method: 'POST',
        body,
      });
      form.replaceChildren(
        make(doc, 'p', { role: 'status' }, [
          kind === 'hide' ? t('requests.sentHide') : t('requests.sent'),
        ]),
        make(doc, 'p', {}, [
          make(doc, 'button', { type: 'button', onclick: close }, [t('requests.close')]),
        ]),
      );
    } catch (err) {
      status.textContent = failureText(err);
      submit.disabled = false;
    }
  });

  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  (form.querySelector('textarea, input:not([readonly])') ?? cancel).focus();
  return { close };
}

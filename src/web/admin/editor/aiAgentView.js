/**
 * The agent view of the AI panel: the text for Claude Code (read-only, in memory only), the
 * short steps, the progress, the expiry and the buttons for a new text and for cancel. The
 * controller in aiMapping.js owns the state and the requests; this module only builds nodes.
 */

import { t, formatDateTime } from '../../shared/i18n/index.js';

/**
 * Element helper. Events go in `on: { click }`; a function given as an attribute is an error,
 * so a handler can never end up as text in the markup.
 *
 * @param {string} tag @param {Record<string, any>} [attrs] @param {any[]} [children]
 */
export function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') node.textContent = String(v);
    else if (k === 'on' && typeof v === 'object') {
      for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
    } else if (k === 'value') node.value = String(v);
    else if (k === 'checked') node.checked = Boolean(v);
    else if (typeof v === 'function') throw new Error(`use on: { ... } for ${k}`);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

/**
 * Copies the text. The clipboard is tried first, then the copy command; when both fail the field
 * is left selected, so the person can copy it by hand.
 *
 * @param {string} text
 * @param {HTMLTextAreaElement} field
 * @returns {Promise<boolean>} whether the text is on the clipboard
 */
export async function copyText(text, field) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused (no permission, or not a secure page): the copy command below is the fallback.
  }
  field.focus();
  field.select();
  try {
    return document.execCommand('copy') === true;
  } catch {
    return false;
  }
}

/**
 * The agent view's nodes, in this order: the progress, the steps, Copy (the main button), the
 * expiry, the text, then New text and Cancel. Copy is near the top, so it stays in view on a
 * phone, where the panel is short.
 *
 * @param {{
 *   text: string | null, expiresAt: string | null, done: number, total: number,
 *   canWrite: boolean, busy: boolean, onCopy: (field: HTMLTextAreaElement) => void,
 *   onNewText: () => void, onCancel: () => void,
 * }} input `text` is null after a reload: the text is never kept in storage; `busy` is true
 * while a request for a new text is out
 * @returns {Node[]}
 */
export function agentPanelNodes({
  text,
  expiresAt,
  done,
  total,
  canWrite,
  busy,
  onCopy,
  onNewText,
  onCancel,
}) {
  const nodes = [
    h('p', {
      role: 'status',
      'data-agent-progress': true,
      text: t('aiAgentProgress', { done, total }),
    }),
  ];
  if (text) {
    const field = h('textarea', {
      id: 'ai-agent-text',
      class: 'ai-agent-text',
      'data-focus-key': 'agent-text',
      readonly: true,
      rows: 4,
      spellcheck: 'false',
      value: text,
    });
    nodes.push(
      h('ol', { class: 'ai-agent-steps' }, [
        h('li', { text: t('aiAgentStep1') }),
        h('li', { text: t('aiAgentStep2') }),
        h('li', { text: t('aiAgentStep3') }),
      ]),
      h('div', { class: 'ai-actions' }, [
        h('button', {
          type: 'button',
          class: 'ai-primary',
          'data-focus-key': 'copy-text',
          text: t('aiCopyInstructions'),
          on: { click: () => onCopy(field) },
        }),
      ]),
    );
    if (expiresAt) {
      nodes.push(
        h('p', {
          class: 'ai-notice',
          text: t('aiAgentExpires', { time: formatDateTime(expiresAt) }),
        }),
      );
    }
    nodes.push(h('label', { for: 'ai-agent-text', text: t('aiAgentTextLabel') }), field);
  } else {
    nodes.push(h('p', { class: 'ai-notice', text: t('aiAgentReopened') }));
  }
  nodes.push(
    h('div', { class: 'ai-actions' }, [
      h('button', {
        type: 'button',
        'data-focus-key': 'new-text',
        text: t('aiNewText'),
        disabled: !canWrite || busy || undefined,
        on: { click: onNewText },
      }),
      h('button', {
        type: 'button',
        'data-focus-key': 'agent-cancel',
        text: t('aiRunCancel'),
        on: { click: onCancel },
      }),
    ]),
  );
  return nodes;
}

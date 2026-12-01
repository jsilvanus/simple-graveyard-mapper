import { t } from './i18n/index.js';

// The human-readable TDM notice (P12): the rights text, and the request
// sentence with the rights holder's address as a mailto link. Every string is
// set with textContent or as a text node, so tenant text is never markup.

/**
 * @param {Document} doc
 * @param {{ text?: string, request?: string | null, email?: string | null }} notice
 *   the `notice` object of a public response
 * @returns {HTMLElement} an aside with the notice; empty when there is no text
 */
export function renderTdmNotice(doc, notice) {
  const aside = doc.createElement('aside');
  aside.className = 'sm-tdm';
  aside.setAttribute('aria-label', t('tdm.title'));
  if (notice?.text) {
    const text = doc.createElement('p');
    text.textContent = notice.text;
    aside.append(text);
  }
  if (notice?.request) {
    const request = doc.createElement('p');
    for (const piece of splitAroundEmail(notice.request, notice.email ?? null)) {
      if (piece.type === 'email') {
        const link = doc.createElement('a');
        link.setAttribute('href', `mailto:${piece.value}`);
        link.textContent = piece.value;
        request.append(link);
      } else {
        request.append(doc.createTextNode(piece.value));
      }
    }
    aside.append(request);
  }
  return aside;
}

/**
 * Splits a text around one email address, so the address can be a link. Pure:
 * the caller builds the DOM. With no address, or when it does not occur, the
 * whole text is one plain piece.
 *
 * @param {string} text
 * @param {string | null} email
 * @returns {Array<{ type: 'text' | 'email', value: string }>}
 */
export function splitAroundEmail(text, email) {
  if (!email) return [{ type: 'text', value: text }];
  const pieces = [];
  let rest = text;
  let at = rest.indexOf(email);
  while (at !== -1) {
    if (at > 0) pieces.push({ type: 'text', value: rest.slice(0, at) });
    pieces.push({ type: 'email', value: email });
    rest = rest.slice(at + email.length);
    at = rest.indexOf(email);
  }
  if (rest !== '') pieces.push({ type: 'text', value: rest });
  return pieces;
}

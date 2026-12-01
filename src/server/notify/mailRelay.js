/**
 * Optional staff notice for new owner requests (P10). Off unless MAIL_RELAY_URL,
 * MAIL_RELAY_TOKEN, MAIL_FROM and STAFF_NOTIFY_EMAIL are all set. The mail says
 * that a request arrived and links to the inbox. It never carries contact data,
 * the reason, the message or the grave code. Sending is fire-and-forget: a
 * failure is logged and never reaches the requester.
 */

/** Longest the relay may take before the notice is given up. */
export const RELAY_TIMEOUT_MS = 5000;

/** @type {Record<string, string>} */
const KIND_LABELS = {
  hide_request: 'Uusi pyyntö haudan piilottamisesta.',
  error_report: 'Uusi virheilmoitus kartasta.',
};

/**
 * Builds the relay payload. Pure, so tests can check it contains no personal data.
 *
 * @param {{ from: string, to: string[], graveyardName: string, kind: 'hide_request' | 'error_report', inboxUrl: string }} input
 * @returns {{ from: string, to: string[], subject: string, text: string }}
 */
export function buildStaffNotice({ from, to, graveyardName, kind, inboxUrl }) {
  const label = KIND_LABELS[kind];
  if (!label) throw new TypeError(`unknown request kind: ${kind}`);
  return {
    from,
    to: [...to],
    subject: `Uusi pyyntö: ${graveyardName}`,
    text: `${label}\n\nKäsittele pyyntö hallintanäkymässä:\n${inboxUrl}\n`,
  };
}

/**
 * @param {string} baseUrl
 * @param {string} tenantSlug
 * @param {string} graveyardSlug
 */
export function inboxUrl(baseUrl, tenantSlug, graveyardSlug) {
  return `${baseUrl.replace(/\/+$/, '')}/admin/#/t/${encodeURIComponent(tenantSlug)}/g/${encodeURIComponent(graveyardSlug)}/requests`;
}

/**
 * Sends the staff notice when the relay is configured. Resolves to false when
 * it is off; resolves after the attempt otherwise, and never throws.
 *
 * @param {{
 *   mail: { relayUrl?: string, relayToken?: string, from?: string, staffNotifyEmail?: string },
 *   baseUrl: string,
 *   tenantSlug: string,
 *   graveyardSlug: string,
 *   graveyardName: string,
 *   kind: 'hide_request' | 'error_report',
 *   logger?: { warn: (obj: object, msg: string) => void },
 *   fetchImpl?: typeof fetch,
 * }} input
 * @returns {Promise<boolean>}
 */
export async function notifyStaff({
  mail,
  baseUrl,
  tenantSlug,
  graveyardSlug,
  graveyardName,
  kind,
  logger,
  fetchImpl = fetch,
}) {
  if (!mail?.relayUrl || !mail?.relayToken || !mail?.from || !mail?.staffNotifyEmail) {
    return false;
  }
  const to = mail.staffNotifyEmail
    .split(',')
    .map((address) => address.trim())
    .filter((address) => address.length > 0);
  const payload = buildStaffNotice({
    from: mail.from,
    to,
    graveyardName,
    kind,
    inboxUrl: inboxUrl(baseUrl, tenantSlug, graveyardSlug),
  });
  try {
    const response = await fetchImpl(mail.relayUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${mail.relayToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
    });
    if (!response.ok) {
      logger?.warn({ status: response.status }, 'staff notice refused by mail relay');
    }
    return response.ok;
  } catch (err) {
    logger?.warn({ err: { name: err?.name, message: err?.message } }, 'staff notice not sent');
    return false;
  }
}

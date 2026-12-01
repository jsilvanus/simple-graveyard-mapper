/**
 * Fetch wrapper for the admin API. Paths are relative to the admin page
 * (`../api/admin/`), so the app works under any path prefix.
 */

export class ApiError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {unknown} [details]
   */
  constructor(status, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

const BASE = '../api/admin/';

/**
 * @param {string} path relative to the admin API root, no leading slash
 * @param {{ method?: string, body?: unknown, form?: FormData, signal?: AbortSignal }} [options]
 */
export async function api(path, { method = 'GET', body, form, signal } = {}) {
  const init = { method, credentials: 'same-origin', headers: {}, signal };
  if (form) {
    init.body = form;
  } else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(new URL(path, new URL(BASE, location.href)), init);
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const message = data?.error ?? `HTTP ${res.status}`;
    throw new ApiError(res.status, message, data?.details);
  }
  return data;
}

/** @param {string} tenant @param {string} graveyard @returns {string} map API prefix */
export function mapPath(tenant, graveyard) {
  return `t/${encodeURIComponent(tenant)}/g/${encodeURIComponent(graveyard)}/`;
}

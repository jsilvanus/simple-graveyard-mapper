import { t } from './i18n/index.js';
import { withLang } from './langSwitch.js';

/**
 * Error from an API call. `status` is 0 when the network failed, and `error`
 * is the message from the JSON body (or a Finnish fallback).
 */
export class ApiError extends Error {
  /**
   * @param {number} status
   * @param {string} error
   * @param {any} [details] `details` from the JSON body, for example validation errors
   */
  constructor(status, error, details) {
    super(error);
    this.name = 'ApiError';
    this.status = status;
    this.error = error;
    this.details = details;
  }
}

/**
 * Calls a JSON endpoint. Bodies are sent as JSON. Any non-2xx answer throws an
 * ApiError whose message comes from the server's `{ error }` field. A FormData
 * body is sent as is, so the browser sets the multipart boundary.
 *
 * @param {string} url
 * @param {{ method?: string, body?: unknown, headers?: Record<string, string>, signal?: AbortSignal }} [options]
 * @returns {Promise<any>} parsed JSON, or null for an empty body
 */
export async function requestJson(url, { method = 'GET', body, headers = {}, signal } = {}) {
  const response = await send(url, { method, body, headers, signal, accept: 'application/json' });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    throw new ApiError(response.status, errorMessage(data, response.status), data?.details);
  }
  return data;
}

/**
 * Fetches text (for example SVG). Non-2xx answers throw an ApiError.
 *
 * @param {string} url
 * @param {{ signal?: AbortSignal, accept?: string }} [options]
 * @returns {Promise<string>}
 */
export async function requestText(url, { signal, accept = '*/*' } = {}) {
  const response = await send(url, { method: 'GET', headers: {}, signal, accept });
  const text = await response.text();
  if (!response.ok) {
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    throw new ApiError(response.status, errorMessage(data, response.status));
  }
  return text;
}

/**
 * @param {string} url
 * @param {{ method: string, body?: unknown, headers: Record<string, string>, signal?: AbortSignal, accept: string }} options
 * @returns {Promise<Response>}
 */
async function send(url, { method, body, headers, signal, accept }) {
  const init = {
    method,
    headers: { Accept: accept, ...headers },
    signal,
  };
  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }
  try {
    return await fetch(withLang(url), init);
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError(0, t('error.network'));
  }
}

/**
 * @param {unknown} data
 * @param {number} status
 * @returns {string}
 */
function errorMessage(data, status) {
  const message = data && typeof data === 'object' ? /** @type {any} */ (data).error : undefined;
  if (typeof message === 'string' && message.length > 0) return message;
  return status === 404 ? t('error.notFound') : t('error.generic');
}

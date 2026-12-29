/**
 * Admin API calls. Paths are relative to the admin page (`../api/admin/`), so
 * the app works under any path prefix. Requests go through the shared
 * `requestJson`, which handles JSON and FormData bodies and errors.
 */
import { ApiError, requestBlob, requestJson } from '../shared/api.js';

export { ApiError };

const BASE = '../api/admin/';

/**
 * @param {string} path relative to the admin API root, no leading slash
 * @param {{ method?: string, body?: unknown, form?: FormData, signal?: AbortSignal }} [options]
 */
export function api(path, { method = 'GET', body, form, signal } = {}) {
  const url = new URL(path, new URL(BASE, location.href)).toString();
  return requestJson(url, { method, body: form ?? body, signal });
}

/** @param {string} path relative to the admin API root, no leading slash @returns {string} absolute URL */
export function apiUrl(path) {
  return new URL(path, new URL(BASE, location.href)).toString();
}

/** @param {string} tenant @param {string} graveyard @returns {string} map API prefix */
export function mapPath(tenant, graveyard) {
  return `t/${encodeURIComponent(tenant)}/g/${encodeURIComponent(graveyard)}/`;
}

/**
 * A binary GET (an image), relative to the admin API root like `api`.
 * @param {string} path
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Blob | null>}
 */
export function apiBlob(path, { signal } = {}) {
  return requestBlob(new URL(path, new URL(BASE, location.href)).toString(), { signal });
}

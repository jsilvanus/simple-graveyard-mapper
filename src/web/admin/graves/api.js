/**
 * Grave API calls for the admin pages. Paths are relative to the admin page
 * (see brief: admin calls use ../api/admin/...), so they work under any prefix.
 */
import { ApiError, requestJson } from '../../shared/api.js';

/**
 * @param {{ tenant: string, graveyard: string }} ctx
 * @returns {string}
 */
export function graveyardBase(ctx) {
  return `../api/admin/t/${encodeURIComponent(ctx.tenant)}/g/${encodeURIComponent(ctx.graveyard)}`;
}

/** @param {{ tenant: string, graveyard: string }} ctx */
export function gravesApi(ctx) {
  const base = graveyardBase(ctx);
  return {
    tdmNotice: () => requestJson(`../api/admin/t/${encodeURIComponent(ctx.tenant)}/tdm-notice`),
    list: (query) => requestJson(`${base}/graves?${new URLSearchParams(query)}`),
    setStatus: (id, status) =>
      requestJson(`${base}/graves/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: { status },
      }),
    locate: (code) => requestJson(`${base}/locate/${encodeURIComponent(code)}`),
    missingLines: () => requestJson(`${base}/graves/missing-lines`),
    denied: ({ withCounts = false } = {}) =>
      requestJson(`${base}/denied-codes${withCounts ? '?with_counts=1' : ''}`),
    addDenied: (grave_code, reason) =>
      requestJson(`${base}/denied-codes`, { method: 'POST', body: { grave_code, reason } }),
    removeDenied: (code) =>
      requestJson(`${base}/denied-codes/${encodeURIComponent(code)}`, { method: 'DELETE' }),
    getConfig: (adapter) => requestJson(`${base}/import-config/${encodeURIComponent(adapter)}`),
    saveConfig: (adapter, config) =>
      requestJson(`${base}/import-config/${encodeURIComponent(adapter)}`, {
        method: 'PUT',
        body: config,
      }),
    commit: (id) =>
      requestJson(`${base}/imports/${encodeURIComponent(id)}/commit`, { method: 'POST' }),
    discard: (id) =>
      requestJson(`${base}/imports/${encodeURIComponent(id)}/discard`, { method: 'POST' }),
    missing: (id, query) =>
      requestJson(
        `${base}/imports/${encodeURIComponent(id)}/missing?${new URLSearchParams(query)}`,
      ),
    decideMissing: (id, body) =>
      requestJson(`${base}/imports/${encodeURIComponent(id)}/missing/decisions`, {
        method: 'POST',
        body,
      }),
  };
}

/**
 * Uploads a file for a dry run. Sends the count of rows removed in the browser
 * in X-Sigma-Removed-Client.
 *
 * @param {{ tenant: string, graveyard: string }} ctx
 * @param {{ adapter: string, type: string, file: Blob, removedClient: number }} input
 */
export async function uploadImport(ctx, { adapter, type, file, removedClient }) {
  const form = new FormData();
  form.append('adapter', adapter);
  form.append('type', type);
  form.append('file', file, 'import.csv');
  return requestJson(`${graveyardBase(ctx)}/imports`, {
    method: 'POST',
    body: form,
    headers: { 'X-Sigma-Removed-Client': String(removedClient) },
  });
}

export { ApiError };

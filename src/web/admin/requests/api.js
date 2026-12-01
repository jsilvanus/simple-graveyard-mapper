/**
 * Staff inbox API calls (P10). Paths are relative to the admin page, as for the
 * grave pages (../api/admin/...).
 */
import { requestJson } from '../../shared/api.js';

/** @param {{ tenant: string, graveyard: string }} ctx */
export function requestsApi(ctx) {
  const base = `../api/admin/t/${encodeURIComponent(ctx.tenant)}/g/${encodeURIComponent(ctx.graveyard)}`;
  return {
    listHide: (status) => requestJson(`${base}/hide-requests?${new URLSearchParams({ status })}`),
    listErrors: (status) => requestJson(`${base}/error-reports?${new URLSearchParams({ status })}`),
    locate: (code) => requestJson(`${base}/locate/${encodeURIComponent(code)}`),
    decideHide: (id, body) =>
      requestJson(`${base}/hide-requests/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
    closeError: (id, body) =>
      requestJson(`${base}/error-reports/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  };
}

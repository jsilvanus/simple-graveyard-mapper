/**
 * "MCP-haku": the tenant's switch and own map address for the public MCP
 * server (P12c), the grants that use this tenant, and a block per grant. Platform
 * admins also see every grant with a revoke button; the list is hidden for others.
 */
import { t } from '../../shared/i18n/index.js';
import { ApiError, requestJson } from '../../shared/api.js';
import { clear, h } from '../graves/dom.js';

/** @param {string | null} value an ISO timestamp @returns {string} */
const when = (value) => (value ? new Date(value).toLocaleDateString('fi-FI') : '–');

/**
 * @param {HTMLElement} container
 * @param {{ tenant: string }} ctx
 */
export function mount(container, ctx) {
  const tenantPath = `../api/admin/t/${encodeURIComponent(ctx.tenant)}`;
  const message = h('p', { role: 'status' });
  const enabled = /** @type {HTMLInputElement} */ (
    h('input', { type: 'checkbox', name: 'mcp_enabled' })
  );
  const baseUrl = /** @type {HTMLInputElement} */ (
    h('input', { type: 'text', name: 'public_base_url', maxlength: '2000' })
  );
  const grantsHost = h('div', { class: 'mcp-grants' });
  const platformHost = h('div', { class: 'mcp-platform' });

  const form = h(
    'form',
    {
      class: 'mcp-form',
      onsubmit: (event) => {
        event.preventDefault();
        save();
      },
    },
    [
      h('p', {}, [t('mcp.admin.hint')]),
      h('label', { class: 'mcp-field' }, [enabled, ' ', t('mcp.admin.enabled')]),
      h('label', { class: 'mcp-field' }, [t('mcp.admin.publicBaseUrl'), baseUrl]),
      h('p', {}, [h('button', { type: 'submit' }, [t('mcp.admin.save')])]),
    ],
  );

  container.replaceChildren(
    h('section', { class: 'mcp-settings' }, [
      h('h2', {}, [t('mcp.admin.title')]),
      form,
      message,
      h('h3', {}, [t('mcp.admin.grants')]),
      grantsHost,
      platformHost,
    ]),
  );

  async function save() {
    message.textContent = '';
    const value = baseUrl.value.trim();
    try {
      await requestJson(`${tenantPath}/settings`, {
        method: 'PATCH',
        body: { mcp_enabled: enabled.checked, public_base_url: value === '' ? null : value },
      });
      message.textContent = t('mcp.admin.saved');
    } catch (err) {
      message.textContent =
        err instanceof ApiError && err.status === 400 ? err.message : t('mcp.admin.failed');
    }
  }

  /**
   * @param {object[]} rows
   * @param {Array<[(row: any) => unknown, string]>} columns
   */
  const table = (rows, columns) =>
    h('table', { class: 'mcp-table' }, [
      h('thead', {}, [
        h(
          'tr',
          {},
          columns.map(([, label]) => h('th', {}, [label])),
        ),
      ]),
      h(
        'tbody',
        {},
        rows.map((row) =>
          h(
            'tr',
            {},
            columns.map(([render]) => h('td', {}, [render(row)])),
          ),
        ),
      ),
    ]);

  async function loadGrants() {
    try {
      const { grants } = await requestJson(`${tenantPath}/mcp/grants`);
      clear(grantsHost);
      if (grants.length === 0) {
        grantsHost.append(h('p', {}, [t('mcp.admin.none')]));
        return;
      }
      const toggle = (row) =>
        h(
          'button',
          {
            type: 'button',
            onclick: async () => {
              await requestJson(`${tenantPath}/mcp/grants/${row.grant_id}/block`, {
                method: row.blocked ? 'DELETE' : 'PUT',
              });
              loadGrants();
            },
          },
          [row.blocked ? t('mcp.admin.unblock') : t('mcp.admin.block')],
        );
      grantsHost.append(
        table(grants, [
          [(r) => r.client_name || '–', t('mcp.admin.col.client')],
          [(r) => when(r.accepted_at), t('mcp.admin.col.accepted')],
          [(r) => when(r.last_used_at), t('mcp.admin.col.lastUsed')],
          [(r) => String(r.calls_30d), t('mcp.admin.col.calls')],
          [
            (r) => (r.blocked ? t('mcp.admin.blocked') : t('mcp.admin.active')),
            t('mcp.admin.col.state'),
          ],
          [toggle, ''],
        ]),
      );
    } catch {
      clear(grantsHost);
    }
  }

  async function loadPlatform() {
    try {
      const { grants } = await requestJson('../api/admin/mcp/grants');
      clear(platformHost);
      platformHost.append(h('h3', {}, [t('mcp.admin.platformTitle')]));
      const revoke = (row) =>
        h(
          'button',
          {
            type: 'button',
            disabled: row.revoked_at ? 'disabled' : undefined,
            onclick: async () => {
              await requestJson(`../api/admin/mcp/grants/${row.grant_id}/revoke`, {
                method: 'POST',
              });
              loadPlatform();
            },
          },
          [t('mcp.admin.revoke')],
        );
      platformHost.append(
        table(grants, [
          [(r) => r.client_name || '–', t('mcp.admin.col.client')],
          [(r) => when(r.accepted_at), t('mcp.admin.col.accepted')],
          [(r) => when(r.last_used_at), t('mcp.admin.col.lastUsed')],
          [(r) => String(r.tenants_30d), t('mcp.admin.tenants')],
          [
            (r) => (r.revoked_at ? t('mcp.admin.revoked') : t('mcp.admin.active')),
            t('mcp.admin.col.state'),
          ],
          [revoke, ''],
        ]),
      );
    } catch (err) {
      // Not a platform admin: the list is simply not shown.
      if (!(err instanceof ApiError && (err.status === 401 || err.status === 403)))
        clear(platformHost);
    }
  }

  requestJson(`${tenantPath}/settings`)
    .then((result) => {
      enabled.checked = result.settings.mcp_enabled === true;
      baseUrl.value = result.settings.public_base_url ?? '';
    })
    .catch(() => {
      message.textContent = t('mcp.admin.failed');
    });
  loadGrants();
  loadPlatform();
}

/** @type {import('../pages.js').PageDef} */
export const mcpPage = {
  id: 'mcp',
  route: 'mcp',
  title: t('mcp.admin.title'),
  right: 'admin',
  mount,
};

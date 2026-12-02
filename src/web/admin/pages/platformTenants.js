/**
 * Platform admin (superuser) page: list, create and rename parishes (tenants).
 */
import { ApiError } from '../api.js';
import { t } from '../../shared/i18n/index.js';
import { clear, h } from '../graves/dom.js';

/** @param {string} value @returns {string} */
const formatDate = (value) => (value ? new Date(value).toLocaleDateString('fi-FI') : '–');

/**
 * @param {HTMLElement} container
 * @param {{
 *   api: typeof import('../api.js').api,
 *   oidcPrefix: string,
 *   signal: AbortSignal,
 * }} ctx
 */
export function mountPlatformTenants(container, ctx) {
  const prefix = ctx.oidcPrefix || 'parish/';
  const message = h('p', { role: 'status' });
  const listHost = h('div', { class: 'admin-table-host' });

  const slugInput = /** @type {HTMLInputElement} */ (
    h('input', {
      type: 'text',
      name: 'slug',
      required: 'true',
      pattern: '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$',
      maxlength: '63',
      placeholder: 'riihimaki',
    })
  );
  const nameInput = /** @type {HTMLInputElement} */ (
    h('input', {
      type: 'text',
      name: 'name',
      required: 'true',
      maxlength: '200',
    })
  );

  const createForm = h(
    'form',
    {
      class: 'admin-form-inline',
      onsubmit: async (event) => {
        event.preventDefault();
        message.textContent = '';
        try {
          await ctx.api('tenants', {
            method: 'POST',
            body: { slug: slugInput.value.trim(), name: nameInput.value.trim() },
          });
          slugInput.value = '';
          nameInput.value = '';
          message.textContent = t('platform.created');
          await load();
        } catch (err) {
          message.textContent = err instanceof ApiError ? err.message : t('error');
        }
      },
    },
    [
      h('label', {}, [t('platform.tenantSlug'), slugInput]),
      h('label', {}, [t('platform.tenantName'), nameInput]),
      h('button', { type: 'submit', class: 'primary' }, [t('platform.createTenant')]),
    ],
  );

  container.replaceChildren(
    h('section', { class: 'admin-manage' }, [
      h('h2', {}, [t('platform.tenantsTitle')]),
      createForm,
      message,
      listHost,
      h('div', { class: 'oidc-box' }, [
        h('p', {}, [t('platform.oidcHint')]),
        h('ul', { class: 'oidc-list' }, [
          h('li', {}, [h('code', {}, [`${prefix}<tenant-slug>/sigma-admin`])]),
          h('li', {}, [h('code', {}, [`${prefix}<tenant-slug>/sigma-map`])]),
          h('li', {}, [h('code', {}, [`${prefix}<tenant-slug>/sigma-<graveyard-slug>:<right>`])]),
        ]),
      ]),
    ]),
  );

  async function load() {
    try {
      const { tenants } = await ctx.api('tenants', { signal: ctx.signal });
      clear(listHost);
      if (!tenants || tenants.length === 0) {
        listHost.append(h('p', {}, [t('platform.noTenants')]));
        return;
      }
      const rows = tenants.map((tenant) => {
        const editInput = /** @type {HTMLInputElement} */ (
          h('input', { type: 'text', value: tenant.name, maxlength: '200' })
        );
        const saveBtn = h(
          'button',
          {
            type: 'button',
            onclick: async () => {
              const nextName = editInput.value.trim();
              if (!nextName) return;
              message.textContent = '';
              try {
                await ctx.api(`tenants/${encodeURIComponent(tenant.slug)}`, {
                  method: 'PATCH',
                  body: { name: nextName },
                });
                message.textContent = t('platform.updated');
                await load();
              } catch (err) {
                message.textContent = err instanceof ApiError ? err.message : t('error');
              }
            },
          },
          [t('platform.save')],
        );
        return h('tr', {}, [
          h('td', {}, [h('code', {}, [tenant.slug])]),
          h('td', {}, [editInput]),
          h('td', {}, [formatDate(tenant.created_at)]),
          h('td', {}, [saveBtn]),
        ]);
      });
      listHost.append(
        h('table', { class: 'admin-table' }, [
          h('thead', {}, [
            h('tr', {}, [
              h('th', {}, [t('platform.tenantSlug')]),
              h('th', {}, [t('platform.tenantName')]),
              h('th', {}, [t('versionCreated')]),
              h('th', {}, ['']),
            ]),
          ]),
          h('tbody', {}, rows),
        ]),
      );
    } catch (err) {
      if (ctx.signal.aborted) return;
      message.textContent = err instanceof ApiError ? err.message : t('loadFailed');
    }
  }

  load();
}

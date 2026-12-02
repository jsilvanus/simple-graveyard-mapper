/**
 * Tenant admin page: add, edit and delete graveyards for a parish (tenant),
 * plus an OIDC group reference for this tenant.
 */
import { ApiError } from '../api.js';
import { t } from '../../shared/i18n/index.js';
import { clear, h } from '../graves/dom.js';
import { pageHash } from '../router.js';

/**
 * @param {HTMLElement} container
 * @param {{
 *   tenant: string,
 *   tenantName: string,
 *   oidcPrefix: string,
 *   api: typeof import('../api.js').api,
 *   onGraveyardsChanged: () => Promise<void>,
 *   signal: AbortSignal,
 * }} ctx
 */
export function mountTenantManage(container, ctx) {
  const prefix = ctx.oidcPrefix || 'parish/';
  const tenantPath = `t/${encodeURIComponent(ctx.tenant)}`;
  const message = h('p', { role: 'status' });
  const listHost = h('div', { class: 'admin-table-host' });

  const slugInput = /** @type {HTMLInputElement} */ (
    h('input', {
      type: 'text',
      name: 'slug',
      required: 'true',
      pattern: '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$',
      maxlength: '63',
      placeholder: 'vanha-hautausmaa',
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
  const sortInput = /** @type {HTMLInputElement} */ (
    h('input', {
      type: 'number',
      name: 'sort',
      value: '0',
      min: '-10000',
      max: '10000',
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
          await ctx.api(`${tenantPath}/graveyards`, {
            method: 'POST',
            body: {
              slug: slugInput.value.trim(),
              name: nameInput.value.trim(),
              sort: Number(sortInput.value || 0),
            },
          });
          slugInput.value = '';
          nameInput.value = '';
          sortInput.value = '0';
          message.textContent = t('tenant.graveyardCreated');
          await ctx.onGraveyardsChanged();
          await load();
        } catch (err) {
          message.textContent = err instanceof ApiError ? err.message : t('error');
        }
      },
    },
    [
      h('label', {}, [t('tenant.graveyardSlug'), slugInput]),
      h('label', {}, [t('tenant.graveyardName'), nameInput]),
      h('label', {}, [t('tenant.graveyardSort'), sortInput]),
      h('button', { type: 'submit', class: 'primary' }, [t('tenant.createGraveyard')]),
    ],
  );

  container.replaceChildren(
    h('section', { class: 'admin-manage' }, [
      h('h2', {}, [t('tenant.manageTitle', { tenant: ctx.tenantName || ctx.tenant })]),
      createForm,
      message,
      listHost,
      h('div', { class: 'oidc-box' }, [
        h('h3', {}, [t('tenant.oidcTitle')]),
        h('p', {}, [t('tenant.oidcHint')]),
        h('ul', { class: 'oidc-list' }, [
          h('li', {}, [h('code', {}, [`${prefix}${ctx.tenant}/sigma-admin`]), ' — ', t('roles.tenantAdmin')]),
          h('li', {}, [h('code', {}, [`${prefix}${ctx.tenant}/sigma-map`]), ' — ', t('roles.mapper')]),
          h('li', {}, [h('code', {}, [`${prefix}${ctx.tenant}/sigma-graves`]), ', ', h('code', {}, [`${prefix}${ctx.tenant}/sigma-import`]), ', ', h('code', {}, [`${prefix}${ctx.tenant}/sigma-requests`]), ', ', h('code', {}, [`${prefix}${ctx.tenant}/sigma-view`])]),
          h('li', {}, [h('code', {}, [`${prefix}${ctx.tenant}/sigma-<graveyard-slug>:<right>`])]),
        ]),
      ]),
    ]),
  );

  async function load() {
    try {
      const { graveyards } = await ctx.api(`${tenantPath}/graveyards`, { signal: ctx.signal });
      clear(listHost);
      if (!graveyards || graveyards.length === 0) {
        listHost.append(h('p', {}, [t('noGraveyards')]));
        return;
      }
      const rows = graveyards.map((g) => {
        const editName = /** @type {HTMLInputElement} */ (
          h('input', { type: 'text', value: g.name, maxlength: '200' })
        );
        const editSort = /** @type {HTMLInputElement} */ (
          h('input', { type: 'number', value: String(g.sort ?? 0), min: '-10000', max: '10000' })
        );
        const saveBtn = h(
          'button',
          {
            type: 'button',
            onclick: async () => {
              message.textContent = '';
              try {
                await ctx.api(`${tenantPath}/graveyards/${encodeURIComponent(g.slug)}`, {
                  method: 'PATCH',
                  body: { name: editName.value.trim(), sort: Number(editSort.value || 0) },
                });
                message.textContent = t('tenant.graveyardUpdated');
                await ctx.onGraveyardsChanged();
                await load();
              } catch (err) {
                message.textContent = err instanceof ApiError ? err.message : t('error');
              }
            },
          },
          [t('platform.save')],
        );
        const deleteBtn = h(
          'button',
          {
            type: 'button',
            class: 'danger',
            onclick: async () => {
              if (!window.confirm(t('tenant.deleteConfirm', { name: g.name }))) return;
              message.textContent = '';
              try {
                await ctx.api(`${tenantPath}/graveyards/${encodeURIComponent(g.slug)}`, {
                  method: 'DELETE',
                });
                message.textContent = t('tenant.graveyardDeleted');
                await ctx.onGraveyardsChanged();
                await load();
              } catch (err) {
                message.textContent = err instanceof ApiError ? err.message : t('error');
              }
            },
          },
          [t('tenant.delete')],
        );
        return h('tr', {}, [
          h('td', {}, [h('code', {}, [g.slug])]),
          h('td', {}, [editName]),
          h('td', {}, [editSort]),
          h('td', { class: 'actions-cell' }, [
            h('a', { href: pageHash(ctx.tenant, g.slug, 'map') }, [t('tenant.openMap')]),
            h('a', { href: pageHash(ctx.tenant, g.slug, 'rights') }, [t('nav.rights')]),
            saveBtn,
            deleteBtn,
          ]),
        ]);
      });
      listHost.append(
        h('table', { class: 'admin-table' }, [
          h('thead', {}, [
            h('tr', {}, [
              h('th', {}, [t('tenant.graveyardSlug')]),
              h('th', {}, [t('tenant.graveyardName')]),
              h('th', {}, [t('tenant.graveyardSort')]),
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

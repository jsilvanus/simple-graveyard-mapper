/**
 * Per-graveyard Rights & Access management page: shows effective rights,
 * OIDC group conventions (including colon-scoped per-graveyard groups), and
 * manages per-graveyard DB user grants.
 */
import { ApiError } from '../api.js';
import { t } from '../../shared/i18n/index.js';
import { clear, h } from '../graves/dom.js';

const ALL_RIGHTS = ['view', 'map', 'import', 'graves', 'requests', 'admin'];

/** @param {string} value @returns {string} */
const formatDate = (value) => (value ? new Date(value).toLocaleDateString('fi-FI') : '–');

/**
 * @param {HTMLElement} container
 * @param {{
 *   tenant: string,
 *   graveyard: string,
 *   rights: string[],
 *   oidcPrefix?: string,
 *   api: typeof import('../api.js').api,
 *   signal: AbortSignal,
 * }} ctx
 */
export function mount(container, ctx) {
  const prefix = ctx.oidcPrefix || 'parish/';
  const grantsPath = `t/${encodeURIComponent(ctx.tenant)}/g/${encodeURIComponent(ctx.graveyard)}/grants`;
  const message = h('p', { role: 'status' });
  const listHost = h('div', { class: 'admin-table-host' });

  const subInput = /** @type {HTMLInputElement} */ (
    h('input', {
      type: 'text',
      name: 'user_sub',
      required: 'true',
      maxlength: '255',
      placeholder: 'oidc-subject-id',
    })
  );

  /** @type {Record<string, HTMLInputElement>} */
  const checkboxes = {};
  const rightChoices = ALL_RIGHTS.map((right) => {
    const cb = /** @type {HTMLInputElement} */ (
      h('input', { type: 'checkbox', name: 'rights', value: right })
    );
    checkboxes[right] = cb;
    return h('label', { class: 'right-checkbox' }, [cb, ' ', t(`rights.right.${right}`)]);
  });

  const grantForm = h(
    'form',
    {
      class: 'rights-form',
      onsubmit: async (event) => {
        event.preventDefault();
        message.textContent = '';
        const sub = subInput.value.trim();
        const selected = ALL_RIGHTS.filter((r) => checkboxes[r].checked);
        if (!sub) return;
        if (selected.length === 0) {
          message.textContent = t('rights.selectOne');
          return;
        }
        try {
          await ctx.api(`${grantsPath}/${encodeURIComponent(sub)}`, {
            method: 'PUT',
            body: { rights: selected },
          });
          subInput.value = '';
          for (const r of ALL_RIGHTS) checkboxes[r].checked = false;
          message.textContent = t('rights.saved');
          await load();
        } catch (err) {
          message.textContent = err instanceof ApiError ? err.message : t('error');
        }
      },
    },
    [
      h('label', {}, [t('rights.userSub'), subInput]),
      h('fieldset', { class: 'rights-fieldset' }, [
        h('legend', {}, [t('rights.rights')]),
        ...rightChoices,
      ]),
      h('p', {}, [h('button', { type: 'submit', class: 'primary' }, [t('rights.addOrUpdate')])]),
    ],
  );

  const effectiveBadges = ctx.rights.map((r) => h('span', { class: 'badge' }, [r]));

  const oidcExamples = ALL_RIGHTS.map((right) =>
    h('li', {}, [
      h('code', {}, [`${prefix}${ctx.tenant}/sigma-${ctx.graveyard}:${right}`]),
      ' — ',
      t(`rights.right.${right}`),
    ]),
  );

  container.replaceChildren(
    h('section', { class: 'admin-manage' }, [
      h('h2', {}, [t('rights.title')]),
      h('div', { class: 'oidc-box' }, [
        h('h3', {}, [t('rights.effectiveTitle')]),
        h('div', { class: 'badge-row' }, effectiveBadges),
      ]),
      h('div', { class: 'oidc-box' }, [
        h('h3', {}, [t('rights.oidcTitle')]),
        h('p', {}, [t('rights.oidcHint')]),
        h('ul', { class: 'oidc-list' }, oidcExamples),
      ]),
      h('h3', {}, [t('rights.grantsTitle')]),
      h('p', {}, [t('rights.grantsHint')]),
      grantForm,
      message,
      listHost,
    ]),
  );

  async function load() {
    try {
      const { grants } = await ctx.api(grantsPath, { signal: ctx.signal });
      clear(listHost);
      if (!grants || grants.length === 0) {
        listHost.append(h('p', {}, [t('rights.none')]));
        return;
      }
      const rows = grants.map((grant) => {
        const editBtn = h(
          'button',
          {
            type: 'button',
            onclick: () => {
              subInput.value = grant.user_sub;
              for (const r of ALL_RIGHTS) checkboxes[r].checked = grant.rights.includes(r);
              subInput.focus();
            },
          },
          [t('platform.editName')],
        );
        const removeBtn = h(
          'button',
          {
            type: 'button',
            class: 'danger',
            onclick: async () => {
              message.textContent = '';
              try {
                await ctx.api(`${grantsPath}/${encodeURIComponent(grant.user_sub)}`, {
                  method: 'DELETE',
                });
                message.textContent = t('rights.removed');
                await load();
              } catch (err) {
                message.textContent = err instanceof ApiError ? err.message : t('error');
              }
            },
          },
          [t('rights.remove')],
        );
        return h('tr', {}, [
          h('td', {}, [h('code', {}, [grant.user_sub])]),
          h(
            'td',
            {},
            grant.rights.map((r) => h('span', { class: 'badge' }, [r])),
          ),
          h('td', {}, [formatDate(grant.created_at)]),
          h('td', { class: 'actions-cell' }, [editBtn, removeBtn]),
        ]);
      });
      listHost.append(
        h('table', { class: 'admin-table' }, [
          h('thead', {}, [
            h('tr', {}, [
              h('th', {}, [t('rights.userSub')]),
              h('th', {}, [t('rights.rights')]),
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

export const rightsPage = {
  id: 'rights',
  route: 'rights',
  get title() {
    return t('nav.rights');
  },
  right: 'admin',
  mount,
};

/** Grave list for staff: filters, cursor paging, hide and unhide. */
import { t } from '../../shared/i18n/fi.js';
import { ApiError } from '../../shared/api.js';
import { gravesApi } from './api.js';
import { clear, h } from './dom.js';

/**
 * @param {HTMLElement} container
 * @param {{ tenant: string, graveyard: string }} ctx
 */
export function mount(container, ctx) {
  const api = gravesApi(ctx);
  const filters = { q: '', section: '', line: '', status: '' };
  let cursor = null;
  const table = h('tbody');
  const message = h('p', { role: 'status' });
  const more = h('button', { type: 'button', hidden: true, onclick: () => load(false) }, [
    t('graves.more'),
  ]);

  const input = (name, placeholder) =>
    h('input', {
      name,
      placeholder,
      oninput: (e) => {
        filters[name] = e.target.value.trim();
        load(true);
      },
    });
  const statusSelect = h(
    'select',
    {
      onchange: (e) => {
        filters.status = e.target.value;
        load(true);
      },
    },
    [
      h('option', { value: '' }, [t('graves.statusAll')]),
      h('option', { value: 'active' }, ['active']),
      h('option', { value: 'hidden' }, ['hidden']),
    ],
  );

  container.replaceChildren(
    h('section', {}, [
      h('h2', {}, [t('graves.list')]),
      h('p', {}, [
        input('q', t('graves.search')),
        ' ',
        input('section', 'Osasto'),
        ' ',
        input('line', 'Rivi'),
        ' ',
        statusSelect,
      ]),
      h('table', {}, [
        h('thead', {}, [
          h('tr', {}, [
            h('th', {}, [t('graves.code')]),
            h('th', {}, [t('graves.name')]),
            h('th', {}, [t('graves.status')]),
            h('th'),
          ]),
        ]),
        table,
      ]),
      more,
      message,
    ]),
  );

  /** @param {boolean} reset */
  async function load(reset) {
    if (reset) {
      cursor = null;
      clear(table);
    }
    const query = {};
    for (const [key, value] of Object.entries(filters)) if (value) query[key] = value;
    if (cursor) query.cursor = cursor;
    try {
      const body = await api.list(query);
      for (const grave of body.graves) table.append(row(grave));
      cursor = body.next_cursor;
      more.hidden = !cursor;
      message.textContent = '';
    } catch (err) {
      message.textContent =
        err instanceof ApiError && err.status === 403 ? t('graves.forbidden') : t('graves.generic');
    }
  }

  /** @param {any} grave */
  function row(grave) {
    const toggle = h('button', { type: 'button', onclick: () => toggleStatus(grave, toggle) }, [
      grave.status === 'active' ? t('graves.hide') : t('graves.unhide'),
    ]);
    return h('tr', { 'data-status': grave.status }, [
      h('td', {}, [grave.grave_code]),
      h('td', {}, [grave.name]),
      h('td', {}, [grave.status]),
      h('td', {}, [toggle]),
    ]);
  }

  /** @param {any} grave @param {HTMLElement} button */
  async function toggleStatus(grave, button) {
    const next = grave.status === 'active' ? 'hidden' : 'active';
    try {
      await api.setStatus(grave.id, next);
      grave.status = next;
      const tr = button.closest('tr');
      tr.dataset.status = next;
      tr.children[2].textContent = next;
      button.textContent = next === 'active' ? t('graves.hide') : t('graves.unhide');
    } catch (err) {
      message.textContent =
        err instanceof ApiError && err.status === 409
          ? t('graves.codeDenied')
          : t('graves.generic');
    }
  }

  load(true);
}

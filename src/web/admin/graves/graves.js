/** Grave list for staff: filters, cursor paging, hide and unhide. */
import { t } from '../../shared/i18n/index.js';
import { ApiError } from '../../shared/api.js';
import { mountMapView } from '../../shared/mapView.js';
import { renderTdmNotice } from '../../shared/tdmNotice.js';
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
  const mapBox = h('div', { class: 'sm-admin-map' });
  // The staff copy of the TDM notice (same text as the public one).
  const noticeBox = h('div', { class: 'graves-notice' });
  api
    .tdmNotice()
    .then((body) => noticeBox.replaceChildren(renderTdmNotice(document, body.notice)))
    .catch(() => {});
  const mapNote = h('p', { role: 'status' });
  const missingList = h('ul');
  const missingNote = h('p', { role: 'status' });
  /** @type {{ destroy: () => void, highlightGrave: (r: object) => void } | null} */
  let mapHandle = null;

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
      noticeBox,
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
      h('h3', {}, [t('graves.map')]),
      mapNote,
      mapBox,
      h('h3', {}, [t('graves.missingLines')]),
      h('p', {}, [
        h('button', { type: 'button', onclick: () => loadMissingLines() }, [
          t('graves.missingLinesShow'),
        ]),
      ]),
      missingNote,
      missingList,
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
    const onMap = h('button', { type: 'button', onclick: () => showOnMap(grave) }, [
      t('graves.onMap'),
    ]);
    return h('tr', { 'data-status': grave.status }, [
      h('td', {}, [grave.grave_code]),
      h('td', {}, [grave.name]),
      h('td', {}, [grave.status]),
      h('td', {}, [toggle, ' ', onMap]),
    ]);
  }

  /**
   * Shows a grave on the public map with the staff locate: the rows and the
   * point. A reason (hidden, denied, off the map) is shown as text.
   * @param {any} grave
   */
  async function showOnMap(grave) {
    mapNote.textContent = t('graves.locating');
    let located;
    try {
      located = await api.locate(grave.grave_code);
    } catch (err) {
      mapNote.textContent = t('graves.generic');
      return;
    }
    const notes = [grave.grave_code];
    if (located.reason) notes.push(t(`graves.reason.${located.reason}`));
    else if (located.point_kind === 'estimated') notes.push(t('graves.estimated'));
    mapNote.textContent = notes.join(' · ');
    mapHandle?.destroy();
    mapHandle = await mountMapView(mapBox, {
      apiBase: '../api/public',
      tenant: ctx.tenant,
      graveyard: ctx.graveyard,
      height: '420px',
    });
    mapHandle.highlightGrave(located);
  }

  /** Graves whose line is missing from the published map. */
  async function loadMissingLines() {
    missingNote.textContent = '';
    missingList.replaceChildren();
    try {
      const body = await api.missingLines();
      if (body.lines.length === 0) {
        missingNote.textContent = t('graves.missingNone');
        return;
      }
      for (const line of body.lines) {
        missingList.append(
          h('li', {}, [
            t('graves.missingItem', {
              section: line.section,
              line: line.line,
              n: line.grave_count,
            }),
          ]),
        );
      }
    } catch (err) {
      missingNote.textContent = t('graves.generic');
    }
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

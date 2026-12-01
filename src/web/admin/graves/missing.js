/**
 * Missing graves of an import dry run (P12d): one row per grave that the file
 * does not contain. Staff choose keep, hide or remove for each; bulk buttons
 * apply one choice to all rows or to the selected ones. Nothing changes until
 * the import is committed.
 */
import { t } from '../../shared/i18n/index.js';
import { h } from './dom.js';

const DECISIONS = ['keep', 'hide', 'remove'];

/**
 * Loads every page of missing graves for a dry run.
 *
 * @param {ReturnType<import('./api.js').gravesApi>} api
 * @param {string} runId
 */
export async function loadAllMissing(api, runId) {
  const items = [];
  let cursor = null;
  do {
    const query = { filter: 'all' };
    if (cursor) query.cursor = cursor;
    const page = await api.missing(runId, query);
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  return items;
}

/**
 * @param {{
 *   api: ReturnType<import('./api.js').gravesApi>,
 *   runId: string,
 *   items: object[],
 *   onUndecided: (count: number) => void,
 * }} options
 * @returns {HTMLElement}
 */
export function renderMissing({ api, runId, items, onUndecided }) {
  /** @type {Map<string, any>} */
  const rows = new Map(items.map((item) => [item.grave_id, { ...item }]));
  const selected = new Set();
  let onlyUndecided = false;
  const body = h('tbody', {});
  const choiceLabel = {
    keep: 'graves.missing.keep',
    hide: 'graves.missing.hide',
    remove: 'graves.missing.remove',
  };

  const undecidedCount = () => [...rows.values()].filter((row) => !row.decision).length;
  const refresh = () => {
    body.replaceChildren(
      ...[...rows.values()].filter((row) => !onlyUndecided || !row.decision).map(rowEl),
    );
    onUndecided(undecidedCount());
  };

  /** Stores decisions on the server, then mirrors them locally. */
  async function apply(ids, decision, requestBody) {
    const result = await api.decideMissing(runId, requestBody);
    for (const id of ids) {
      const row = rows.get(id);
      if (row) row.decision = decision;
    }
    selected.clear();
    return result;
  }

  function rowEl(row) {
    return h('tr', {}, [
      h('td', {}, [
        h('input', {
          type: 'checkbox',
          'aria-label': t('graves.missing.select'),
          checked: selected.has(row.grave_id),
          onchange: (e) =>
            e.target.checked ? selected.add(row.grave_id) : selected.delete(row.grave_id),
        }),
      ]),
      h('td', {}, [row.grave_code]),
      h('td', {}, [row.name]),
      h('td', {}, [`${row.birth ?? ''} – ${row.death ?? ''}`]),
      h('td', {}, [row.status]),
      h('td', {}, [
        row.possible_change_name
          ? t('graves.missing.possible', { name: row.possible_change_name })
          : '',
      ]),
      h(
        'td',
        { role: 'radiogroup', 'aria-label': t('graves.missing.choice') },
        DECISIONS.map((decision) =>
          h('label', { class: 'graves-choice' }, [
            h('input', {
              type: 'radio',
              name: `missing-${row.grave_id}`,
              value: decision,
              checked: row.decision === decision,
              onchange: () =>
                apply([row.grave_id], decision, {
                  decisions: [{ grave_id: row.grave_id, decision }],
                }).then(refresh),
            }),
            ` ${t(choiceLabel[decision])}`,
          ]),
        ),
      ),
    ]);
  }

  const bulk = (decision, labelKey) =>
    h(
      'button',
      {
        type: 'button',
        onclick: () => {
          if (
            decision === 'remove' &&
            !window.confirm(t('graves.missing.confirmRemove', { count: rows.size }))
          )
            return;
          const ids = [...rows.keys()];
          apply(ids, decision, { all: true, decision, filter: 'all' }).then(refresh);
        },
      },
      [t(labelKey)],
    );
  const bulkSelected = (decision, labelKey) =>
    h(
      'button',
      {
        type: 'button',
        onclick: () => {
          const ids = [...selected];
          if (ids.length === 0) return;
          apply(ids, decision, {
            decisions: ids.map((grave_id) => ({ grave_id, decision })),
          }).then(refresh);
        },
      },
      [t(labelKey)],
    );

  const section = h('section', { class: 'graves-missing' }, [
    h('p', { role: 'alert' }, [t('graves.missing.banner', { count: rows.size })]),
    h('p', {}, [
      h('label', {}, [
        h('input', {
          type: 'checkbox',
          onchange: (e) => {
            onlyUndecided = e.target.checked;
            refresh();
          },
        }),
        ` ${t('graves.missing.onlyUndecided')}`,
      ]),
    ]),
    h('p', {}, [
      bulk('keep', 'graves.missing.allKeep'),
      ' ',
      bulk('hide', 'graves.missing.allHide'),
      ' ',
      bulk('remove', 'graves.missing.allRemove'),
    ]),
    h('p', {}, [
      bulkSelected('keep', 'graves.missing.selKeep'),
      ' ',
      bulkSelected('hide', 'graves.missing.selHide'),
      ' ',
      bulkSelected('remove', 'graves.missing.selRemove'),
    ]),
    h('table', {}, [
      h('thead', {}, [
        h('tr', {}, [
          h('th', {}, ['']),
          h('th', { scope: 'col' }, [t('graves.missing.code')]),
          h('th', { scope: 'col' }, [t('graves.missing.name')]),
          h('th', { scope: 'col' }, [t('graves.missing.years')]),
          h('th', { scope: 'col' }, [t('graves.missing.state')]),
          h('th', { scope: 'col' }, [t('graves.missing.change')]),
          h('th', { scope: 'col' }, [t('graves.missing.choice')]),
        ]),
      ]),
      body,
    ]),
  ]);
  refresh();
  return section;
}

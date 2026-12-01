/**
 * Staff inbox for owner requests (P10): two tabs, a status filter, the list and
 * a detail panel with contact data, verification and the decision. Text is set
 * with textContent. Contact data is shown here only; it is cleared 30 days after
 * the request is handled.
 */
import { t } from '../../shared/i18n/index.js';
import { ApiError } from '../../shared/api.js';
import { clear, h } from '../graves/dom.js';
import { requestsApi } from './api.js';
import { mountMapView } from '../../shared/mapView.js';

/** Status choices per tab. */
const FILTERS = {
  hide: [
    ['open', 'requests.statusOpen'],
    ['accepted', 'requests.statusAccepted'],
    ['declined', 'requests.statusDeclined'],
    ['closed', 'requests.statusClosed'],
    ['all', 'requests.statusAll'],
  ],
  error: [
    ['open', 'requests.statusOpen'],
    ['closed', 'requests.statusClosed'],
    ['all', 'requests.statusAll'],
  ],
};

/** @param {string | null | undefined} iso @returns {string} a short local date */
function shortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('fi-FI');
}

/** @param {unknown} err @returns {string} a Finnish message; server text is not shown */
function failure(err) {
  return err instanceof ApiError && err.status === 409
    ? t('requests.conflict')
    : t('requests.failed');
}

/**
 * @param {HTMLElement} container
 * @param {{ tenant: string, graveyard: string, rights: string[], navigate: (hash: string) => void, signal: AbortSignal }} ctx
 * @returns {() => void} cleanup
 */
export function mount(container, ctx) {
  const api = requestsApi(ctx);
  let kind = 'hide';
  let status = 'open';
  /** @type {any[]} */
  let rows = [];
  /** @type {any | null} */
  let selected = null;
  /** @type {{ destroy: () => void } | null} */
  let mapHandle = null;

  const tabs = h('div', { role: 'tablist' });
  const filter = h('select', {
    'aria-label': t('requests.statusOpen'),
    onchange: (e) => {
      status = e.target.value;
      load();
    },
  });
  const list = h('ul', { 'aria-label': t('requests.tabHide') });
  const listMessage = h('p', { role: 'status' });
  const detail = h('section', { 'aria-live': 'polite' }, [h('p', {}, [t('requests.pick')])]);

  const renderTabs = () => {
    tabs.replaceChildren(
      ...[
        ['hide', t('requests.tabHide')],
        ['error', t('requests.tabErrors')],
      ].map(([id, label]) =>
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            'aria-selected': String(kind === id),
            onclick: () => {
              if (kind === id) return;
              kind = id;
              status = 'open';
              selected = null;
              renderTabs();
              renderFilter();
              detail.replaceChildren(h('p', {}, [t('requests.pick')]));
              load();
            },
          },
          [label],
        ),
      ),
    );
  };

  const renderFilter = () => {
    filter.replaceChildren(
      ...FILTERS[kind].map(([value, key]) =>
        h('option', { value, selected: value === status }, [t(key)]),
      ),
    );
    filter.value = status;
  };

  const renderList = () => {
    list.replaceChildren(
      ...rows.map((row) =>
        h('li', {}, [
          h(
            'button',
            {
              type: 'button',
              'aria-current': selected?.id === row.id ? 'true' : undefined,
              onclick: () => show(row.id),
            },
            [
              h('strong', {}, [row.grave_code ?? '—']),
              ' ',
              h('span', {}, [shortDate(row.created_at)]),
              ' ',
              h('span', {}, [row.status]),
            ],
          ),
        ]),
      ),
    );
    listMessage.textContent = rows.length === 0 ? t('requests.empty') : '';
  };

  async function load() {
    listMessage.textContent = t('requests.loading');
    try {
      const data = kind === 'hide' ? await api.listHide(status) : await api.listErrors(status);
      rows = kind === 'hide' ? data.requests : data.reports;
      renderList();
    } catch (err) {
      if (ctx.signal?.aborted) return;
      rows = [];
      list.replaceChildren();
      listMessage.textContent = t('requests.loadFailed');
    }
  }

  /** @param {string} id */
  function show(id) {
    mapHandle?.destroy();
    mapHandle = null;
    selected = rows.find((row) => row.id === id) ?? null;
    renderList();
    if (!selected) return;
    detail.replaceChildren(kind === 'hide' ? hideDetail(selected) : errorDetail(selected));
  }

  /**
   * Draws the grave on the published map with the staff locate result.
   * @param {string} code
   * @param {HTMLElement} box
   */
  async function showOnMap(code, box) {
    box.textContent = t('requests.locating');
    try {
      const located = await api.locate(code);
      mapHandle?.destroy();
      box.replaceChildren();
      mapHandle = await mountMapView(box, {
        apiBase: '../api/public',
        tenant: ctx.tenant,
        graveyard: ctx.graveyard,
        height: '320px',
      });
      if (located) mapHandle.highlightGrave(located);
      else box.textContent = t('map.notFound', { target: code });
    } catch (err) {
      box.textContent = err?.status === 403 ? t('requests.noMapRight') : t('requests.locateFailed');
    }
  }

  /** @param {any} row */
  function mapBlock(row) {
    if (!row.grave_code) return null;
    const box = h('div', { class: 'req-map' });
    return h('div', {}, [
      h('button', { type: 'button', onclick: () => showOnMap(row.grave_code, box) }, [
        t('requests.locate'),
      ]),
      box,
    ]);
  }

  /** @param {any} row */
  function contactBlock(row) {
    if (!row.contact_email && !row.contact_phone) {
      return h('p', {}, [
        row.contact_cleared_at
          ? t('requests.cleared', { date: shortDate(row.contact_cleared_at) })
          : t('requests.noContact'),
      ]);
    }
    return h('ul', { 'aria-label': t('requests.contact') }, [
      row.contact_email
        ? h('li', {}, [h('a', { href: `mailto:${row.contact_email}` }, [row.contact_email])])
        : null,
      row.contact_phone
        ? h('li', {}, [h('a', { href: `tel:${row.contact_phone}` }, [row.contact_phone])])
        : null,
    ]);
  }

  /** @param {any} row */
  function hideDetail(row) {
    const decided = row.status !== 'open';
    const verification = h(
      'select',
      { name: 'verification', 'aria-label': t('requests.verification'), disabled: decided },
      [
        h('option', { value: '' }, [t('requests.choose')]),
        h('option', { value: 'verified_in_person' }, [t('requests.verifiedInPerson')]),
        h('option', { value: 'verified_by_phone' }, [t('requests.verifiedByPhone')]),
        h('option', { value: 'not_verified' }, [t('requests.notVerified')]),
      ],
    );
    const note = h('textarea', {
      name: 'note',
      maxlength: '2000',
      rows: '3',
      disabled: decided,
      'aria-label': t('requests.note'),
    });
    const message = h('p', { role: 'status' });
    const act = async (decision) => {
      const body = { decision };
      if (decision === 'accept') {
        if (!verification.value || verification.value === 'not_verified') {
          message.textContent = t('requests.acceptNeedsVerification');
          return;
        }
        body.verification = verification.value;
      } else if (verification.value) {
        body.verification = verification.value;
      }
      if (note.value.trim()) body.note = note.value.trim();
      try {
        await api.decideHide(row.id, body);
        message.textContent = t('requests.decided');
        await load();
        show(row.id);
      } catch (err) {
        message.textContent = failure(err);
      }
    };
    return h('article', { 'aria-labelledby': 'req-detail-title' }, [
      h('h3', { id: 'req-detail-title' }, [t('requests.detail'), ' ', row.grave_code ?? '']),
      h('p', {}, [row.reason]),
      h('h4', {}, [t('requests.contact')]),
      contactBlock(row),
      h('p', {}, [t('requests.retentionNote')]),
      mapBlock(row),
      decided
        ? h('p', {}, [`${row.status} · ${row.verification ?? ''} · ${shortDate(row.handled_at)}`])
        : h('div', {}, [
            h('label', {}, [t('requests.verification'), ' ', verification]),
            h('label', {}, [t('requests.note'), ' ', note]),
            h('p', {}, [
              h('button', { type: 'button', onclick: () => act('accept') }, [t('requests.accept')]),
              ' ',
              h('button', { type: 'button', onclick: () => act('decline') }, [
                t('requests.decline'),
              ]),
            ]),
          ]),
      message,
    ]);
  }

  /** @param {any} row */
  function errorDetail(row) {
    const decided = row.status !== 'open';
    const note = h('textarea', {
      name: 'note',
      maxlength: '2000',
      rows: '3',
      disabled: decided,
      'aria-label': t('requests.note'),
    });
    const message = h('p', { role: 'status' });
    return h('article', { 'aria-labelledby': 'req-detail-title' }, [
      h('h3', { id: 'req-detail-title' }, [t('requests.tabErrors'), ' ', row.grave_code ?? '']),
      h('p', {}, [row.message]),
      row.location
        ? h('p', {}, [`x ${Math.round(row.location.x)}, y ${Math.round(row.location.y)}`])
        : null,
      mapBlock(row),
      h('h4', {}, [t('requests.contact')]),
      contactBlock(row),
      decided
        ? h('p', {}, [`${row.status} · ${shortDate(row.handled_at)}`])
        : h('div', {}, [
            h('label', {}, [t('requests.note'), ' ', note]),
            h('p', {}, [
              h(
                'button',
                {
                  type: 'button',
                  onclick: async () => {
                    try {
                      const note2 = note.value.trim();
                      await api.closeError(
                        row.id,
                        note2 ? { status: 'closed', note: note2 } : { status: 'closed' },
                      );
                      message.textContent = t('requests.decided');
                      await load();
                      show(row.id);
                    } catch (err) {
                      message.textContent = failure(err);
                    }
                  },
                },
                [t('requests.closeReport')],
              ),
            ]),
          ]),
      message,
    ]);
  }

  container.replaceChildren(
    h('section', {}, [
      h('h2', {}, [t('requests.adminNav')]),
      tabs,
      h('p', {}, [h('label', {}, [t('requests.status'), ' ', filter])]),
      h('div', { class: 'req-layout' }, [h('div', {}, [listMessage, list]), detail]),
    ]),
  );
  renderTabs();
  renderFilter();
  load();

  return () => {
    clear(container);
  };
}

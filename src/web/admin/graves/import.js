/** Import wizard: adapter and type, file, client pre-filter preview, dry run report, commit or discard. */
import { renderTdmNotice } from '../../shared/tdmNotice.js';
import { t } from '../../shared/i18n/index.js';
import { defaultConfig } from '../../../shared/import/hauta-prime.js';
import { ApiError } from '../../shared/api.js';
import { gravesApi, uploadImport } from './api.js';
import { clear, h } from './dom.js';
import { prefilter } from './prefilter.js';
import { loadAllMissing, renderMissing } from './missing.js';

/** Adapters offered in the wizard. Each adapter's config comes from the server. */
const ADAPTERS = ['hauta-prime'];

/**
 * @param {HTMLElement} container
 * @param {{ tenant: string, graveyard: string }} ctx
 */
export function mount(container, ctx) {
  const api = gravesApi(ctx);
  /** @type {object | null} */
  let staffNotice = null;
  api
    .tdmNotice()
    .then((body) => {
      staffNotice = body.notice;
    })
    .catch(() => {});
  const state = { adapter: ADAPTERS[0], type: 'additive', file: null, config: null, pre: null };

  const adapterSelect = h(
    'select',
    { id: 'imp-adapter', onchange: (e) => (state.adapter = e.target.value) },
    ADAPTERS.map((name) => h('option', { value: name }, [name])),
  );
  const typeSelect = h(
    'select',
    { id: 'imp-type', onchange: (e) => (state.type = e.target.value) },
    [
      h('option', { value: 'additive' }, [t('graves.typeAdditive')]),
      h('option', { value: 'replacing' }, [t('graves.typeReplacing')]),
      h('option', { value: 'full' }, [t('graves.typeFull')]),
    ],
  );
  const fileInput = h('input', {
    type: 'file',
    accept: '.csv,text/csv',
    onchange: (e) => {
      state.file = e.target.files[0] ?? null;
      state.pre = null;
      preview.replaceChildren();
    },
  });
  const preview = h('div', { class: 'graves-preview' });
  const report = h('div', { class: 'graves-report', role: 'status' });

  const previewButton = h('button', { type: 'button', onclick: () => runPreview() }, [
    t('graves.preview'),
  ]);
  const dryRunButton = h('button', { type: 'button', onclick: () => runDryRun() }, [
    t('graves.dryRun'),
  ]);

  container.replaceChildren(
    h('section', { class: 'graves-import' }, [
      h('h2', {}, [t('graves.import')]),
      h('label', {}, [t('graves.adapter'), ' ', adapterSelect]),
      ' ',
      h('label', {}, [t('graves.mode'), ' ', typeSelect]),
      h('p', {}, [h('label', {}, [t('graves.file'), ' ', fileInput])]),
      h('p', {}, [previewButton, ' ', dryRunButton]),
      preview,
      report,
    ]),
  );

  /** Pre-filter the file in the browser; only kept rows are uploaded. */
  async function runPreview() {
    if (!state.file) {
      report.textContent = t('graves.pick');
      return;
    }
    try {
      const config = await loadConfig();
      const text = await state.file.text();
      const result = prefilter(text, config);
      state.pre = result;
      preview.replaceChildren(
        h('p', {}, [t('graves.previewRemoved', { count: result.removedCount })]),
        h('p', {}, [`${result.keptCount}`]),
        ...(staffNotice ? [renderTdmNotice(document, staffNotice)] : []),
      );
    } catch (err) {
      report.textContent = messageFor(err);
    }
  }

  /** Uses the stored config for the graveyard, or the adapter defaults. */
  async function loadConfig() {
    if (state.config && state.config.adapter === state.adapter) return state.config.config;
    const { config } = await api.getConfig(state.adapter).catch(() => ({
      config: defaultConfig(),
    }));
    state.config = { adapter: state.adapter, config };
    return config;
  }

  async function runDryRun() {
    if (!state.file) {
      report.textContent = t('graves.pick');
      return;
    }
    if (!state.pre) await runPreview();
    if (!state.pre) return;
    try {
      const body = await uploadImport(ctx, {
        adapter: state.adapter,
        type: state.type,
        file: new Blob([state.pre.csv], { type: 'text/csv' }),
        removedClient: state.pre.removedCount,
      });
      renderReport(body);
    } catch (err) {
      report.textContent = messageFor(err);
    }
  }

  function renderReport(body) {
    clear(report);
    const c = body.run.counts;
    report.append(
      h('p', {}, [
        t('graves.counts', {
          received: c.received,
          invalid: c.invalid,
          denied: c.denied,
          duplicates: c.duplicates,
          existing: c.existing,
          to_insert: c.to_insert,
          to_update: c.to_update,
          missing: c.missing,
          possible_change: c.possible_change,
          line_not_on_map: c.line_not_on_map,
        }),
      ]),
    );
    for (const warning of body.run.warnings) {
      if (warning === 'no_published_map') report.append(h('p', {}, [t('graves.warnNoMap')]));
    }
    for (const outcome of ['to_insert', 'existing', 'denied', 'duplicate', 'invalid']) {
      const rows = body.examples[outcome] ?? [];
      if (rows.length === 0) continue;
      report.append(
        h('details', {}, [
          h('summary', {}, [
            `${t('graves.examples', { outcome: t(`graves.outcome.${outcome}`) })} (${rows.length})`,
          ]),
          h(
            'ul',
            {},
            rows.map((row) =>
              h('li', {}, [
                outcome === 'invalid'
                  ? `${row.rowNumber}: ${row.grave_code_raw} — ${errorText(row.error)}`
                  : `${row.rowNumber}: ${row.grave_code} ${row.name}`,
              ]),
            ),
          ),
        ]),
      );
    }
    if (body.run.status === 'dry_run') {
      const commitButton = h(
        'button',
        { type: 'button', disabled: c.missing > 0, onclick: () => commit(body.run.id) },
        [t('graves.commit')],
      );
      if (c.missing > 0) {
        const undecided = h('p', { role: 'status' }, []);
        const onUndecided = (count) => {
          undecided.textContent = count > 0 ? t('graves.missing.undecided', { count }) : '';
          commitButton.disabled = count > 0;
        };
        report.append(h('p', {}, [t('graves.missing.undecided', { count: c.missing })]));
        loadAllMissing(api, body.run.id)
          .then((items) =>
            report.append(
              renderMissing({ api, runId: body.run.id, items, onUndecided }),
              undecided,
            ),
          )
          .catch((err) => (report.textContent = messageFor(err)));
      }
      report.append(
        h('p', {}, [
          commitButton,
          ' ',
          h('button', { type: 'button', onclick: () => discard(body.run.id) }, [
            t('graves.discard'),
          ]),
        ]),
      );
    }
  }

  async function commit(id) {
    try {
      const result = await api.commit(id);
      report.replaceChildren(
        h('p', {}, [
          t('graves.committed', {
            inserted: result.committed.inserted,
            updated: result.committed.updated,
            kept: result.committed.kept,
            hidden: result.committed.hidden,
            removed: result.committed.removed,
          }),
        ]),
      );
    } catch (err) {
      report.textContent = messageFor(err);
    }
  }

  async function discard(id) {
    try {
      await api.discard(id);
      report.replaceChildren(h('p', {}, [t('graves.discarded')]));
    } catch (err) {
      report.textContent = messageFor(err);
    }
  }
}

/** @param {unknown} err */
function messageFor(err) {
  if (err instanceof ApiError && err.status === 403) return t('graves.forbidden');
  if (err instanceof ApiError && err.error) return err.error;
  return t('graves.generic');
}

/** @param {string} code */
function errorText(code) {
  const key = `graves.error.${code}`;
  const text = t(key);
  return text === key ? t('graves.generic') : text;
}

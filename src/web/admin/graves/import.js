/** Import wizard: two-file Hauta-Prime or single-file CSV pre-filter, confirmation, dry run report, commit or discard. */
import { renderTdmNotice } from '../../shared/tdmNotice.js';
import { t } from '../../shared/i18n/index.js';
import { defaultConfig } from '../../../shared/import/hauta-prime.js';
import {
  defaultTwoFileOptions,
  prefilterTwoFiles,
} from '../../../shared/import/hauta-prime-two-file.js';
import { ApiError } from '../../shared/api.js';
import { gravesApi, uploadImport } from './api.js';
import { clear, h } from './dom.js';
import { prefilter } from './prefilter.js';
import { loadAllMissing, renderMissing } from './missing.js';

/** Adapters offered in the wizard. Each adapter's config comes from the server. */
const ADAPTERS = ['hauta-prime'];
const PREVIEW_ROW_LIMIT = 200;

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

  const defaults = defaultTwoFileOptions();
  const state = {
    adapter: ADAPTERS[0],
    type: 'additive',
    sourceMode: 'two-file',
    file: null,
    gravesFile: null,
    deceasedFile: null,
    config: null,
    pre: null,
    twoFileOpts: defaults,
  };

  const resetPre = () => {
    state.pre = null;
    preview.replaceChildren();
  };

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
  const sourceModeSelect = h(
    'select',
    {
      id: 'imp-source-mode',
      onchange: (e) => {
        state.sourceMode = e.target.value;
        resetPre();
        renderFileSection();
      },
    },
    [
      h('option', { value: 'two-file' }, [t('graves.twoFile.modeTwo')]),
      h('option', { value: 'single-file' }, [t('graves.twoFile.modeSingle')]),
    ],
  );

  const fileInput = h('input', {
    type: 'file',
    accept: '.csv,.tsv,.txt,text/csv,text/tab-separated-values',
    onchange: (e) => {
      state.file = e.target.files[0] ?? null;
      resetPre();
    },
  });
  const gravesFileInput = h('input', {
    id: 'imp-graves-file',
    type: 'file',
    accept: '.csv,.tsv,.txt,text/csv,text/tab-separated-values',
    onchange: (e) => {
      state.gravesFile = e.target.files[0] ?? null;
      resetPre();
    },
  });
  const deceasedFileInput = h('input', {
    id: 'imp-deceased-file',
    type: 'file',
    accept: '.csv,.tsv,.txt,text/csv,text/tab-separated-values',
    onchange: (e) => {
      state.deceasedFile = e.target.files[0] ?? null;
      resetPre();
    },
  });

  const numInput = (value, { optional = false, onChange }) =>
    h('input', {
      type: 'number',
      min: '1',
      max: '500',
      value: value === null ? '' : String(value),
      style: 'width: 4.5em',
      onchange: (e) => {
        const raw = e.target.value.trim();
        if (optional && raw === '') onChange(null);
        else {
          const parsed = Number.parseInt(raw, 10);
          if (Number.isFinite(parsed) && parsed >= 1) onChange(parsed);
        }
        resetPre();
      },
    });

  const twoFileSettings = h('details', {}, [
    h('summary', {}, [t('graves.twoFile.settings')]),
    h('p', {}, [
      h('label', {}, [
        t('graves.twoFile.gravesStartLine'),
        ' ',
        numInput(defaults.gravesStartLine, {
          onChange: (v) => (state.twoFileOpts.gravesStartLine = v),
        }),
      ]),
      ' ',
      h('label', {}, [
        t('graves.twoFile.colGrave'),
        ' ',
        numInput(defaults.gravesColumns.grave, {
          onChange: (v) => (state.twoFileOpts.gravesColumns.grave = v),
        }),
      ]),
      ' ',
      h('label', {}, [
        t('graves.twoFile.colCurrent'),
        ' ',
        numInput(defaults.gravesColumns.current, {
          optional: true,
          onChange: (v) => (state.twoFileOpts.gravesColumns.current = v),
        }),
      ]),
      ' ',
      h('label', {}, [
        t('graves.twoFile.colHistorical'),
        ' ',
        numInput(defaults.gravesColumns.historical, {
          onChange: (v) => (state.twoFileOpts.gravesColumns.historical = v),
        }),
      ]),
    ]),
    h('p', {}, [
      h('label', {}, [
        t('graves.twoFile.deceasedStartLine'),
        ' ',
        numInput(defaults.deceasedStartLine, {
          onChange: (v) => (state.twoFileOpts.deceasedStartLine = v),
        }),
      ]),
      ' ',
      h('label', {}, [
        t('graves.twoFile.colName'),
        ' ',
        numInput(defaults.deceasedColumns.name, {
          onChange: (v) => (state.twoFileOpts.deceasedColumns.name = v),
        }),
      ]),
      ' ',
      h('label', {}, [
        t('graves.twoFile.colHetu'),
        ' ',
        numInput(defaults.deceasedColumns.hetu, {
          optional: true,
          onChange: (v) => (state.twoFileOpts.deceasedColumns.hetu = v),
        }),
      ]),
      ' ',
      h('label', {}, [
        t('graves.twoFile.colDeathDate'),
        ' ',
        numInput(defaults.deceasedColumns.deathDate, {
          optional: true,
          onChange: (v) => (state.twoFileOpts.deceasedColumns.deathDate = v),
        }),
      ]),
      ' ',
      h('label', {}, [
        t('graves.twoFile.colDeceasedGrave'),
        ' ',
        numInput(defaults.deceasedColumns.grave, {
          onChange: (v) => (state.twoFileOpts.deceasedColumns.grave = v),
        }),
      ]),
    ]),
  ]);

  const fileSection = h('div', { class: 'graves-files' });
  const preview = h('div', { class: 'graves-preview' });
  const report = h('div', { class: 'graves-report', role: 'status' });

  const previewButton = h('button', { type: 'button', onclick: () => runPreview() }, [
    t('graves.preview'),
  ]);
  const dryRunButton = h('button', { type: 'button', onclick: () => runDryRun() }, [
    t('graves.dryRun'),
  ]);

  function renderFileSection() {
    if (state.sourceMode === 'two-file') {
      fileSection.replaceChildren(
        h('p', {}, [h('label', {}, [t('graves.twoFile.gravesFile'), ' ', gravesFileInput])]),
        h('p', {}, [h('label', {}, [t('graves.twoFile.deceasedFile'), ' ', deceasedFileInput])]),
        twoFileSettings,
      );
      dryRunButton.hidden = true;
    } else {
      fileSection.replaceChildren(h('p', {}, [h('label', {}, [t('graves.file'), ' ', fileInput])]));
      dryRunButton.hidden = false;
    }
  }
  renderFileSection();

  container.replaceChildren(
    h('section', { class: 'graves-import' }, [
      h('h2', {}, [t('graves.import')]),
      h('p', {}, [
        h('label', {}, [t('graves.adapter'), ' ', adapterSelect]),
        ' ',
        h('label', {}, [t('graves.mode'), ' ', typeSelect]),
        ' ',
        h('label', {}, [t('graves.twoFile.mode'), ' ', sourceModeSelect]),
      ]),
      fileSection,
      h('p', {}, [previewButton, ' ', dryRunButton]),
      preview,
      report,
    ]),
  );

  /** Pre-filter the file(s) in the browser; only kept rows are uploaded. */
  async function runPreview() {
    clear(report);
    if (state.sourceMode === 'two-file') {
      if (!state.gravesFile || !state.deceasedFile) {
        report.textContent = t('graves.twoFile.pickBoth');
        return;
      }
      try {
        const config = await loadConfig();
        const [gravesText, deceasedText] = await Promise.all([
          state.gravesFile.text(),
          state.deceasedFile.text(),
        ]);
        const result = prefilterTwoFiles({
          gravesText,
          deceasedText,
          options: state.twoFileOpts,
          config,
        });
        state.pre = result;
        renderTwoFilePreview(result);
      } catch (err) {
        report.textContent = messageFor(err);
      }
      return;
    }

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

  function renderTwoFilePreview(result) {
    const nodes = [
      h('p', {}, [
        t('graves.twoFile.summary', {
          total: result.totalDeceased,
          removed: result.removedCount,
          kept: result.keptCount,
          hetu: result.hetuConvertedCount,
          missingBirth: result.missingBirthCount,
          missingDeath: result.missingDeathCount,
        }),
      ]),
    ];
    if (result.hetuInvalidCount > 0) {
      nodes.push(h('p', {}, [t('graves.twoFile.hetuInvalid', { count: result.hetuInvalidCount })]));
    }
    if (result.strippedRows.length > 0) {
      nodes.push(
        h('details', {}, [
          h('summary', {}, [
            `${t('graves.twoFile.historicalList')} (${result.strippedRows.length})`,
          ]),
          h(
            'ul',
            {},
            result.strippedRows
              .slice(0, PREVIEW_ROW_LIMIT)
              .map((row) => h('li', {}, [`${row.rowNumber}: ${row.grave_code} ${row.name}`])),
          ),
        ]),
      );
    }
    if (result.keptRows.length > 0) {
      nodes.push(
        h('details', {}, [
          h('summary', {}, [`${t('graves.twoFile.keptList')} (${result.keptRows.length})`]),
          h(
            'ul',
            {},
            result.keptRows.slice(0, PREVIEW_ROW_LIMIT).map((row) => {
              const dates = [row.birth_date, row.death_date].filter(Boolean).join(' – ');
              return h('li', {}, [
                `${row.rowNumber}: ${row.grave_code} ${row.name}${dates ? ` (${dates})` : ''}`,
              ]);
            }),
          ),
        ]),
      );
    }
    if (staffNotice) nodes.push(renderTdmNotice(document, staffNotice));
    nodes.push(
      h('p', {}, [
        h('button', { type: 'button', onclick: () => sendPreprocessed() }, [
          t('graves.twoFile.confirmSend'),
        ]),
      ]),
    );
    preview.replaceChildren(...nodes);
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

  async function sendPreprocessed() {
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

  async function runDryRun() {
    if (!state.file) {
      report.textContent = t('graves.pick');
      return;
    }
    if (!state.pre) await runPreview();
    if (!state.pre) return;
    await sendPreprocessed();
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

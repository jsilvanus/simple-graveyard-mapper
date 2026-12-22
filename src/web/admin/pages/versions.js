import { api, ApiError, mapPath } from '../api.js';
import { t } from '../../shared/i18n/index.js';
import { createCanvas, parseForCanvas } from '../editor/canvas.js';
import { serialize, parse } from '../../../shared/svg/index.js';

/**
 * Versions page: list, read-only view, diff (two versions, or a version against
 * the working copy) and rollback. Rollback writes the chosen version into the
 * working copy; it does not publish.
 *
 * @type {import('../pages.js').PageDef}
 */
export const versionsPage = {
  id: 'versions',
  route: 'versions',
  title: t('navVersions'),
  right: 'view',
  mount(container, ctx) {
    const base = mapPath(ctx.tenant, ctx.graveyard);
    const canWrite = ctx.rights.includes('map') || ctx.rights.includes('admin');
    const list = document.createElement('ul');
    list.className = 'versions';
    const msg = document.createElement('p');
    msg.setAttribute('role', 'status');
    const viewer = document.createElement('div');
    viewer.className = 'stage version-view';
    const page = document.createElement('section');
    page.className = 'versions-page';
    const h = document.createElement('h2');
    h.textContent = t('versionsTitle');

    const diffControls = document.createElement('div');
    diffControls.className = 'version-diff-controls';
    const diffFrom = document.createElement('select');
    diffFrom.setAttribute('aria-label', t('diffFrom'));
    const diffTo = document.createElement('select');
    diffTo.setAttribute('aria-label', t('diffTo'));
    const diffButton = button(t('diffButton'), () => compare(diffFrom.value, diffTo.value));
    const diffLabel = document.createElement('span');
    diffLabel.textContent = t('diffFrom');
    const diffToLabel = document.createElement('span');
    diffToLabel.textContent = t('diffToLabel');
    diffControls.append(diffLabel, diffFrom, diffToLabel, diffTo, diffButton);

    const importInput = document.createElement('input');
    importInput.type = 'file';
    importInput.accept = '.svg,image/svg+xml';
    importInput.hidden = true;
    importInput.addEventListener('change', onImportPicked);

    const importButton = document.createElement('button');
    importButton.type = 'button';
    importButton.textContent = t('import');
    importButton.disabled = !canWrite;
    importButton.addEventListener('click', () => importInput.click());

    const headerDiv = document.createElement('div');
    headerDiv.style.display = 'flex';
    headerDiv.style.justifyContent = 'space-between';
    headerDiv.style.alignItems = 'center';
    headerDiv.append(h, importButton);

    page.append(
      headerDiv,
      highlightSettings(base, canWrite),
      diffControls,
      msg,
      list,
      viewer,
      importInput,
    );
    container.append(page);

    const canvas = createCanvas(viewer);

    const fail = (err) => {
      msg.textContent = err instanceof ApiError ? err.message : t('error');
    };

    async function loadList() {
      try {
        const { versions } = await api(`${base}map/versions`, { signal: ctx.signal });
        const { drafts } = await api(`${base}map/drafts`, { signal: ctx.signal });
        populateDiffControls(versions, drafts);
        list.replaceChildren();

        if (versions.length === 0 && drafts.length === 0) {
          msg.textContent = t('empty');
          return;
        }

        // Show drafts first (most recent)
        if (drafts.length > 0) {
          const draftHeading = document.createElement('li');
          draftHeading.className = 'section-heading';
          draftHeading.textContent = t('drafts');
          draftHeading.style.fontWeight = 'bold';
          draftHeading.style.marginTop = '1em';
          list.append(draftHeading);

          for (const d of drafts) {
            const row = document.createElement('li');
            row.className = 'draft-row';
            const label = document.createElement('span');
            label.textContent = `${t('draft')} #${d.draft_no} · ${d.note || '—'} · ${new Date(d.created_at).toLocaleString('fi-FI')} · ${t('by')} ${d.created_by}`;
            const open = button(t('openReadOnly'), () => showDraft(d.draft_no));
            const exp = button(t('exportSvg'), async () => {
              try {
                const { draft } = await api(`${base}map/drafts/${d.draft_no}`, {
                  signal: ctx.signal,
                });
                exportSvg(`draft-${d.draft_no}`, draft.svg);
              } catch (err) {
                fail(err);
              }
            });
            row.append(label, open, exp);
            if (canWrite) {
              row.append(button(t('publishDraft'), () => publishDraft(d.draft_no)));
            }
            row.append(summary(d.summary));
            list.append(row);
          }
        }

        // Show published versions
        if (versions.length > 0) {
          const pubHeading = document.createElement('li');
          pubHeading.className = 'section-heading';
          pubHeading.textContent = t('published');
          pubHeading.style.fontWeight = 'bold';
          pubHeading.style.marginTop = '1em';
          list.append(pubHeading);

          for (const v of versions) {
            const row = document.createElement('li');
            row.className = 'version-row';
            const isLatest = v === versions[0];
            const label = document.createElement('span');
            const latestTag = isLatest ? ` [${t('latest')}]` : '';
            label.textContent = `${t('versionNo')} ${v.version_no} · ${v.note || '—'} · ${new Date(v.created_at).toLocaleString('fi-FI')} · ${t('by')} ${v.created_by}${latestTag}`;
            if (isLatest) label.style.fontWeight = 'bold';
            const open = button(t('openReadOnly'), () => showVersion(v.version_no));
            const exp = button(t('exportSvg'), async () => {
              try {
                const { version } = await api(`${base}map/versions/${v.version_no}`, {
                  signal: ctx.signal,
                });
                exportSvg(v.version_no, version.svg);
              } catch (err) {
                fail(err);
              }
            });
            row.append(label, open, exp);
            if (canWrite) row.append(button(t('rollback'), () => rollback(v.version_no)));
            row.append(summary(v.summary));
            list.append(row);
          }
        }
      } catch (err) {
        fail(err);
      }
    }

    async function showDraft(no) {
      try {
        const { draft } = await api(`${base}map/drafts/${no}`, { signal: ctx.signal });
        drawDoc(draft.svg);
        msg.textContent = `${t('readOnly')}: ${t('draft')} #${no}`;
      } catch (err) {
        fail(err);
      }
    }

    async function showVersion(no) {
      try {
        const { version } = await api(`${base}map/versions/${no}`, { signal: ctx.signal });
        drawDoc(version.svg);
        msg.textContent = `${t('readOnly')}: ${t('versionNo')} ${no}`;
      } catch (err) {
        fail(err);
      }
    }

    function exportSvg(no, svgText) {
      const link = document.createElement('a');
      const blob = new Blob([svgText], { type: 'image/svg+xml' });
      link.href = URL.createObjectURL(blob);
      link.download = `graveyard-map-v${no}.svg`;
      link.click();
      URL.revokeObjectURL(link.href);
    }

    function populateDiffControls(versions, drafts) {
      const previousFrom = diffFrom.value;
      const previousTo = diffTo.value;
      diffFrom.replaceChildren();
      diffTo.replaceChildren();

      for (const draft of drafts) {
        const option = document.createElement('option');
        option.value = `draft:${draft.draft_no}`;
        option.textContent = `${t('draft')} #${draft.draft_no}`;
        diffFrom.append(option);
        diffTo.append(option.cloneNode(true));
      }
      for (const version of versions) {
        const option = document.createElement('option');
        option.value = `version:${version.version_no}`;
        option.textContent = `${t('versionNo')} ${version.version_no}`;
        diffFrom.append(option);
        diffTo.append(option.cloneNode(true));
      }

      const workingOption = document.createElement('option');
      workingOption.value = 'working';
      workingOption.textContent = t('workingCopy');
      diffTo.append(workingOption);

      if (previousFrom && [...diffFrom.options].some((option) => option.value === previousFrom)) {
        diffFrom.value = previousFrom;
      } else if (versions.length > 0) {
        diffFrom.value = `version:${versions[0].version_no}`;
      } else if (drafts.length > 0) {
        diffFrom.value = `draft:${drafts[0].draft_no}`;
      }

      if (previousTo && [...diffTo.options].some((option) => option.value === previousTo)) {
        diffTo.value = previousTo;
      } else {
        diffTo.value = 'working';
      }
    }

    async function compare(from, to) {
      try {
        const data = await api(
          `${base}map/diff?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
          { signal: ctx.signal },
        );
        const d = data.diff;
        openDiffDialog(data.diff_svg, d, from, to);
        msg.textContent = '';
      } catch (err) {
        fail(err);
      }
    }

    function openDiffDialog(svgText, diff, from, to) {
      const dialog = document.createElement('dialog');
      dialog.className = 'version-diff-dialog modal-dialog';
      const title = document.createElement('h2');
      title.textContent = t('versionDiff');
      const close = button(t('close'), () => dialog.close());
      close.className = 'version-diff-close';
      const header = document.createElement('div');
      header.className = 'dialog-header';
      header.append(title, close);

      const subtitle = document.createElement('p');
      subtitle.className = 'version-diff-subtitle';
      subtitle.textContent = `${selectedDiffLabel(diffFrom, from)} → ${selectedDiffLabel(diffTo, to)}`;

      const stage = document.createElement('div');
      stage.className = 'stage version-diff-map';
      const canvas = createCanvas(stage);
      drawCanvas(canvas, svgText);

      const changes = document.createElement('aside');
      changes.className = 'version-diff-list';
      changes.append(
        legend(),
        diffList(t('diffAdded'), diff.added),
        diffList(t('diffRemoved'), diff.removed),
        diffList(t('diffChanged'), diff.changed),
      );

      const body = document.createElement('div');
      body.className = 'version-diff-body';
      body.append(stage, changes);
      dialog.append(header, subtitle, body);
      dialog.addEventListener('close', () => {
        canvas.destroy();
        dialog.remove();
      });
      document.body.append(dialog);
      dialog.showModal();
    }

    async function rollback(no) {
      if (!confirm(t('rollbackConfirm'))) return;
      try {
        await api(`${base}map/rollback`, {
          method: 'POST',
          body: { version_no: no },
          signal: ctx.signal,
        });
        msg.textContent = t('rollbackDone');
      } catch (err) {
        fail(err);
      }
    }

    async function publishDraft(no) {
      const note = prompt(t('publishNote'));
      if (note === null) return; // User cancelled
      try {
        const res = await api(`${base}map/publish-draft`, {
          method: 'POST',
          body: { draft_no: no, note },
          signal: ctx.signal,
        });
        msg.textContent = `${t('publishDone')} ${t('versionNo')} ${res.version.version_no}`;
        await loadList();
      } catch (err) {
        fail(err);
      }
    }

    function drawDoc(svgText) {
      drawCanvas(canvas, svgText);
    }

    function drawCanvas(targetCanvas, svgText) {
      const parsed = parse(svgText);
      targetCanvas.layers.replaceChildren();
      const node = parseForCanvas(serialize(parsed));
      for (const layer of node.childNodes) {
        if (
          layer.nodeType === 1 &&
          layer.getAttribute('data-layer') &&
          layer.getAttribute('data-layer') !== 'background'
        ) {
          const g = document.importNode(layer, true);
          targetCanvas.layers.append(g);
        }
      }
      const vb = (parsed.documentElement.getAttribute('viewBox') ?? '0 0 1000 1000')
        .split(/\s+/)
        .map(Number);
      targetCanvas.fit({ minX: vb[0], minY: vb[1], maxX: vb[0] + vb[2], maxY: vb[1] + vb[3] });
    }

    async function onImportPicked(e) {
      const file = e.target.files?.[0];
      if (!file) return;
      const form = new FormData();
      form.append('file', file);
      try {
        await api(`${base}map/import-version`, {
          method: 'POST',
          form,
          signal: ctx.signal,
        });
        msg.textContent = t('importAsVersion');
        await loadList();
      } catch (err) {
        fail(err);
      }
      importInput.value = '';
    }

    loadList().catch(fail);

    return () => {
      canvas.destroy();
      page.remove();
    };
  },
};

/** Built-in colours, shown until the graveyard has its own. Matches the public map. */
const HIGHLIGHT_DEFAULTS = { section: '#0072b2', line: '#e69f00', grave: '#b3261e' };

/**
 * The default highlight colours of the public map. They belong to the graveyard,
 * not to a version, so saving them needs no publish.
 * @param {string} base map API prefix
 * @param {boolean} canWrite
 * @returns {HTMLElement}
 */
function highlightSettings(base, canWrite) {
  const box = document.createElement('fieldset');
  box.className = 'highlight-settings';
  const legend = document.createElement('legend');
  legend.textContent = t('highlightDefaults');
  const msg = document.createElement('p');
  msg.setAttribute('role', 'status');
  const inputs = {};
  const rows = ['section', 'line', 'grave'].map((key) => {
    const input = document.createElement('input');
    input.type = 'color';
    input.disabled = !canWrite;
    input.setAttribute('aria-label', t(`highlight.${key}`));
    inputs[key] = input;
    const label = document.createElement('label');
    label.append(t(`highlight.${key}`), input);
    return label;
  });
  const save = button(t('highlightSave'), async () => {
    try {
      await api(`${base}map/highlight-colors`, {
        method: 'PUT',
        body: { section: inputs.section.value, line: inputs.line.value, grave: inputs.grave.value },
      });
      msg.textContent = t('highlightSaved');
    } catch {
      msg.textContent = t('highlightSaveFailed');
    }
  });
  save.disabled = !canWrite;
  box.append(legend, ...rows, save, msg);
  api(`${base}map/highlight-colors`)
    .then(({ colors }) => {
      for (const key of Object.keys(inputs))
        inputs[key].value = colors[key] ?? HIGHLIGHT_DEFAULTS[key];
    })
    .catch(() => {
      msg.textContent = t('highlightLoadFailed');
    });
  return box;
}

function button(text, onclick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.addEventListener('click', onclick);
  return b;
}

function heading(text) {
  const h = document.createElement('h3');
  h.textContent = text;
  return h;
}

function diffList(title, items) {
  const wrap = document.createElement('div');
  wrap.append(heading(`${title} (${items.length})`));
  const ul = document.createElement('ul');
  for (const item of items) {
    const li = document.createElement('li');
    li.textContent = item.id ?? JSON.stringify(item);
    ul.append(li);
  }
  wrap.append(ul);
  return wrap;
}

function summary(value) {
  const box = document.createElement('small');
  box.className = 'version-summary';
  const addedOrChanged = [...(value?.added ?? []), ...(value?.changed ?? [])];
  const parts = [];
  if (addedOrChanged.length > 0) {
    parts.push(`${t('versionAddedOrChanged')}: ${addedOrChanged.join('; ')}`);
  }
  if (value?.removed?.length > 0) {
    parts.push(`${t('diffRemoved')}: ${value.removed.join('; ')}`);
  }
  box.textContent = parts.join(' · ') || t('versionMetadataOnly');
  return box;
}

function legend() {
  const box = document.createElement('p');
  box.className = 'diff-map-legend';
  box.append(
    Object.assign(document.createElement('span'), {
      className: 'diff-map-added',
      textContent: t('diffAdded'),
    }),
    ' · ',
    Object.assign(document.createElement('span'), {
      className: 'diff-map-removed',
      textContent: t('diffRemoved'),
    }),
  );
  return box;
}

function selectedDiffLabel(select, value) {
  const option = [...select.options].find((item) => item.value === value);
  return option?.textContent ?? value;
}

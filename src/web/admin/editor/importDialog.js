/**
 * Import dialog for sigma file upload.
 * Modal UI for configuring import options (merge mode, background strategy).
 */

import { api } from '../api.js';
import { t } from '../../shared/i18n/index.js';
import { sigmaContents } from '../core/sigmaContents.js';

// Helper to create elements with attributes and children
function el(tag, attrs = {}, children = []) {
  const element = document.createElement(tag);

  // Children may be passed as the second argument: el('div', [child, ...]).
  if (Array.isArray(attrs)) {
    children = attrs;
    attrs = {};
  }

  if (typeof attrs === 'string') {
    // If second arg is string, it's the text content
    element.textContent = attrs;
  } else if (typeof attrs === 'object') {
    // Handle attributes
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'text') {
        element.textContent = value;
      } else if (key === 'innerHTML') {
        element.innerHTML = value;
      } else if (key === 'style' && typeof value === 'object') {
        Object.assign(element.style, value);
      } else if (key.startsWith('on')) {
        element[key] = value;
      } else if (key === 'class') {
        element.className = value;
      } else {
        element.setAttribute(key, value);
      }
    }
  }

  // Handle children (second or third argument)
  if (Array.isArray(children)) {
    for (const child of children) {
      if (child instanceof Node) {
        element.appendChild(child);
      } else if (typeof child === 'string') {
        element.appendChild(document.createTextNode(child));
      }
    }
  }

  return element;
}

/**
 * Create import dialog element.
 *
 * @param {string} mapBase - Map API prefix, from mapPath(tenant, graveyard)
 * @param {string} graveyardName - Display name
 * @param {Object} callbacks - { onImportStart, onConflicts, onSuccess, onError }
 * @returns {HTMLElement} Dialog element
 */
export function createImportDialog(mapBase, graveyardName, callbacks = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'import-dialog modal-dialog';

  // Import options state
  const options = {
    merge_mode: 'additive',
    background_strategy: 'merge',
  };

  let isImporting = false;
  let chosen = false;

  const fileInput = el('input', {
    type: 'file',
    accept: '.sigma,application/zip',
    id: 'sigma-file-input',
    style: { display: 'none' },
  });

  const fileNameDisplay = el('div', {
    class: 'file-name-display',
    text: t('selectFile'),
  });

  const selectFileBtn = el('button', {
    class: 'btn btn-secondary',
    text: t('chooseFile'),
    onclick: () => fileInput.click(),
  });

  const mergeModeLegend = el('fieldset', { class: 'merge-mode-options' }, [
    el('legend', { text: t('mergeMode') }),
    el('div', { class: 'radio-group' }, [
      el('label', [
        el('input', {
          type: 'radio',
          name: 'merge_mode',
          value: 'additive',
          checked: true,
          onchange: (e) => {
            options.merge_mode = e.target.value;
            updateDescription();
          },
        }),
        el('span', { text: t('mergeAdditive') }),
        el('small', { text: t('mergeAdditiveDesc') }),
      ]),
      el('label', [
        el('input', {
          type: 'radio',
          name: 'merge_mode',
          value: 'conflict-aware',
          onchange: (e) => {
            options.merge_mode = e.target.value;
            updateDescription();
          },
        }),
        el('span', { text: t('mergeConflictAware') }),
        el('small', { text: t('mergeConflictAwareDesc') }),
      ]),
      el('label', [
        el('input', {
          type: 'radio',
          name: 'merge_mode',
          value: 'fresh',
          onchange: (e) => {
            options.merge_mode = e.target.value;
            updateDescription();
          },
        }),
        el('span', { text: t('mergeFresh') }),
        el('small', { text: t('mergeFreshDesc') }),
      ]),
      el('label', [
        el('input', {
          type: 'radio',
          name: 'merge_mode',
          value: 'skip',
          onchange: (e) => {
            options.merge_mode = e.target.value;
            updateDescription();
          },
        }),
        el('span', { text: t('vectorSkip') }),
        el('small', { text: t('vectorSkipDesc') }),
      ]),
    ]),
  ]);

  const bgStrategyLegend = el('fieldset', { class: 'bg-strategy-options' }, [
    el('legend', { text: t('backgroundStrategy') }),
    el('div', { class: 'radio-group' }, [
      el('label', [
        el('input', {
          type: 'radio',
          name: 'background_strategy',
          value: 'merge',
          checked: true,
          onchange: (e) => {
            options.background_strategy = e.target.value;
            updateButton();
          },
        }),
        el('span', { text: t('bgStrategyMerge') }),
        el('small', { text: t('bgStrategyMergeDesc') }),
      ]),
      el('label', [
        el('input', {
          type: 'radio',
          name: 'background_strategy',
          value: 'replace',
          onchange: (e) => {
            options.background_strategy = e.target.value;
            updateButton();
          },
        }),
        el('span', { text: t('bgStrategyReplace') }),
        el('small', { text: t('bgStrategyReplaceDesc') }),
      ]),
      el('label', [
        el('input', {
          type: 'radio',
          name: 'background_strategy',
          value: 'skip',
          onchange: (e) => {
            options.background_strategy = e.target.value;
            updateButton();
          },
        }),
        el('span', { text: t('bgStrategySkip') }),
        el('small', { text: t('bgStrategySkipDesc') }),
      ]),
    ]),
  ]);

  const vectorsMissing = el('p', { class: 'part-missing', text: t('importNoVectors') });
  const bgMissing = el('p', { class: 'part-missing', text: t('importNoBackground') });
  mergeModeLegend.append(vectorsMissing);
  bgStrategyLegend.append(bgMissing);
  let contents = { vectors: true, background: true };

  /** A part the file does not hold is set to "don't import" and cannot be changed. */
  function showContents() {
    for (const [fieldset, name, missing, has, fallback] of [
      [mergeModeLegend, 'merge_mode', vectorsMissing, contents.vectors, 'additive'],
      [bgStrategyLegend, 'background_strategy', bgMissing, contents.background, 'merge'],
    ]) {
      const radios = [...fieldset.querySelectorAll('input')];
      const wasMissing = radios[0].disabled;
      if (!has) options[name] = 'skip';
      else if (wasMissing) options[name] = fallback;
      for (const radio of radios) {
        radio.disabled = !has;
        radio.checked = radio.value === options[name];
      }
      missing.hidden = has;
    }
    updateDescription();
  }

  const descriptionEl = el('div', {
    class: 'merge-description',
    innerHTML: getMergeDescription(options.merge_mode),
  });

  const updateDescription = () => {
    descriptionEl.innerHTML = getMergeDescription(options.merge_mode);
    updateButton();
  };

  /** Nothing to do without a file, or with both parts off. */
  function updateButton() {
    importBtn.disabled =
      !chosen || (options.merge_mode === 'skip' && options.background_strategy === 'skip');
  }

  const importBtn = el('button', {
    class: 'btn btn-primary',
    text: t('importFile'),
    disabled: true,
    onclick: performImport,
  });

  const cancelBtn = el('button', {
    class: 'btn btn-secondary',
    text: t('cancel'),
    onclick: () => dialog.close(),
  });

  const progressContainer = el('div', {
    class: 'import-progress',
    style: { display: 'none' },
  });

  const progressBar = el('div', {
    class: 'progress-bar',
  });

  const progressText = el('div', {
    class: 'progress-text',
  });

  progressContainer.appendChild(progressBar);
  progressContainer.appendChild(progressText);

  // Handle file selection
  fileInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    fileNameDisplay.textContent = file.name;
    chosen = false;
    updateButton();
    const found = await sigmaContents(file);
    if (fileInput.files[0] !== file) return;
    contents = found;
    chosen = true;
    showContents();
  });

  async function performImport() {
    if (!fileInput.files[0] || isImporting) return;
    // Import writes into the working draft, so ask first. Cancel sends nothing.
    const confirmKey =
      options.merge_mode === 'fresh' ? 'importConfirmReplace' : 'importConfirmMerge';
    if (!window.confirm(t(confirmKey))) return;

    isImporting = true;
    importBtn.disabled = true;
    selectFileBtn.disabled = true;
    mergeModeLegend.style.display = 'none';
    bgStrategyLegend.style.display = 'none';
    progressContainer.style.display = 'block';

    try {
      progressText.textContent = t('uploadingFile');
      progressBar.style.width = '25%';

      const formData = new FormData();
      formData.append('sigma_file', fileInput.files[0]);
      formData.append('merge_mode', options.merge_mode);
      formData.append('background_strategy', options.background_strategy);

      if (callbacks.onImportStart) callbacks.onImportStart();

      const response = await api(`${mapBase}import`, { method: 'POST', form: formData });

      progressBar.style.width = '75%';

      if (response.status === 'conflicts_detected') {
        progressText.textContent = t('conflictsDetected', {
          count: response.conflict_count,
        });
        progressBar.style.width = '100%';

        // Store session for conflict resolution
        dialog.importSessionId = response.import_session_id;
        dialog.conflicts = response.conflicts;

        if (callbacks.onConflicts) {
          setTimeout(() => {
            callbacks.onConflicts(response);
          }, 500);
        }
      } else if (response.success) {
        progressText.textContent = t('importComplete');
        progressBar.style.width = '100%';

        if (callbacks.onSuccess) {
          setTimeout(() => {
            callbacks.onSuccess(response);
          }, 500);
        }
      }
    } catch (error) {
      progressText.textContent = `Error: ${error.message}`;
      progressBar.style.width = '0%';
      progressBar.style.backgroundColor = '#dc3545';

      if (callbacks.onError) {
        callbacks.onError(error);
      }
    } finally {
      isImporting = false;
      updateButton();
      selectFileBtn.disabled = false;
    }
  }

  dialog.appendChild(
    el('div', { class: 'dialog-header' }, [
      el('h2', { text: t('importSigmaFile') }),
      el('button', {
        class: 'close-btn',
        'aria-label': t('close'),
        onclick: () => dialog.close(),
        innerHTML: '&times;',
      }),
    ]),
  );

  dialog.appendChild(
    el('div', { class: 'dialog-body' }, [
      el('div', { class: 'file-selection' }, [
        el('p', { text: t('selectSigmaFile') }),
        fileInput,
        selectFileBtn,
        fileNameDisplay,
      ]),

      el('div', { class: 'merge-options' }, [descriptionEl, mergeModeLegend, bgStrategyLegend]),

      progressContainer,
    ]),
  );

  dialog.appendChild(
    el('div', { class: 'dialog-footer' }, [
      el('div', { class: 'button-group' }, [cancelBtn, importBtn]),
    ]),
  );

  showContents();
  return dialog;
}

function getMergeDescription(mergeMode) {
  const descriptions = {
    additive: t('mergeAdditiveFullDesc'),
    'conflict-aware': t('mergeConflictAwareFullDesc'),
    fresh: t('mergeFreshFullDesc'),
    skip: t('vectorSkipDesc'),
  };
  return descriptions[mergeMode] || '';
}

/**
 * Show import dialog.
 * @param {HTMLElement} dialog - Dialog element from createImportDialog
 */
export function showImportDialog(dialog) {
  dialog.showModal();
}

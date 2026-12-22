/**
 * Merge conflict resolver UI.
 * Side-by-side diff viewer for resolving import conflicts.
 */

import { api } from '../api.js';
import { t } from '../../shared/i18n/index.js';

// Helper to create elements with attributes and children
function el(tag, attrs = {}, children = []) {
  const element = document.createElement(tag);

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
  } else if (Array.isArray(attrs) && typeof attrs !== 'string') {
    // Children as second argument (when no attrs)
    for (const child of attrs) {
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
 * Create conflict resolver dialog.
 *
 * @param {string} mapBase - Map API prefix, from mapPath(tenant, graveyard)
 * @param {string} importSessionId - Import session UUID
 * @param {Array} conflicts - Conflict objects from import response
 * @param {Object} callbacks - { onResolved, onError, onCancel }
 * @returns {HTMLElement} Dialog element
 */
export function createConflictResolver(mapBase, importSessionId, conflicts, callbacks = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'conflict-resolver modal-dialog modal-large';

  if (!conflicts || conflicts.length === 0) {
    dialog.appendChild(el('div', { class: 'dialog-body' }, [el('p', { text: t('noConflicts') })]));
    return dialog;
  }

  let currentIndex = 0;
  let resolvedCount = 0;
  const resolutions = new Map(); // element_id -> resolution

  const updateCurrentConflict = () => {
    const conflict = conflicts[currentIndex];
    conflictListEl.querySelectorAll('li').forEach((item, idx) => {
      item.classList.toggle('active', idx === currentIndex);
      item.classList.toggle('resolved', resolutions.has(conflicts[idx].element_id));
    });

    updateConflictDetail(conflict);
    updateProgress();
  };

  const updateConflictDetail = (conflict) => {
    const detail = document.querySelector('.conflict-detail');
    if (!detail) return;

    detail.innerHTML = '';
    detail.appendChild(
      el('div', { class: 'conflict-header' }, [
        el('h3', {
          text: `${t('element')}: ${conflict.element_id} (${conflict.element_type})`,
        }),
        el('p', {
          text: t('conflictEditsDesc', {
            local: conflict.local_edit_count,
            imported: conflict.imported_edit_count,
          }),
        }),
      ]),
    );

    // Side-by-side comparison
    detail.appendChild(
      el('div', { class: 'conflict-comparison' }, [
        el('div', { class: 'comparison-side local-side' }, [
          el('h4', { text: t('localVersion') }),
          el('div', { class: 'edit-history' }, [
            el('p', {
              text: t('edits', { count: conflict.local_edit_count }),
            }),
            el('small', { text: t('yourChanges') }),
          ]),
          el('button', {
            class: 'btn btn-outline-primary resolution-btn',
            text: t('keepLocal'),
            onclick: () => resolveConflict('keep_local'),
          }),
        ]),

        el('div', { class: 'comparison-divider' }, [el('div', { text: 'VS' })]),

        el('div', { class: 'comparison-side imported-side' }, [
          el('h4', { text: t('importedVersion') }),
          el('div', { class: 'edit-history' }, [
            el('p', {
              text: t('edits', { count: conflict.imported_edit_count }),
            }),
            el('small', { text: t('importedChanges') }),
          ]),
          el('button', {
            class: 'btn btn-outline-primary resolution-btn',
            text: t('takeImported'),
            onclick: () => resolveConflict('take_imported'),
          }),
        ]),
      ]),
    );

    detail.appendChild(
      el('div', { class: 'conflict-manual-option' }, [
        el('p', { text: t('manualEditOption') }),
        el('button', {
          class: 'btn btn-outline-secondary',
          text: t('manualEdit'),
          onclick: () => resolveConflict('manual_edit'),
        }),
      ]),
    );
  };

  const conflictListEl = el('ul', {
    class: 'conflict-list',
  });

  // Build conflict list
  conflicts.forEach((conflict, idx) => {
    const item = el('li', {
      class: idx === 0 ? 'active' : '',
      text: `${conflict.element_id} (${conflict.element_type})`,
      onclick: () => {
        currentIndex = idx;
        updateCurrentConflict();
      },
    });

    const badge = el('span', {
      class: 'conflict-badge',
      text: `${conflict.local_edit_count}:${conflict.imported_edit_count}`,
      title: t('localVsImportedEdits'),
    });

    item.appendChild(badge);
    conflictListEl.appendChild(item);
  });

  const progressText = el('div', { class: 'progress-text' });
  const updateProgress = () => {
    progressText.textContent = t('conflictProgress', {
      current: currentIndex + 1,
      total: conflicts.length,
      resolved: resolvedCount,
    });
  };

  updateProgress();

  async function resolveConflict(resolution) {
    const conflict = conflicts[currentIndex];

    try {
      const payload = {
        import_session_id: importSessionId,
        element_id: conflict.element_id,
        resolution: resolution,
      };

      const response = await api(`${mapBase}resolve-conflict`, { method: 'POST', body: payload });

      resolutions.set(conflict.element_id, resolution);
      resolvedCount++;

      if (response.status === 'all_conflicts_resolved') {
        // All conflicts done
        progressText.textContent = t('allConflictsResolved');

        if (callbacks.onResolved) {
          setTimeout(() => {
            callbacks.onResolved(response);
          }, 500);
        }
      } else {
        // Move to next conflict
        if (currentIndex < conflicts.length - 1) {
          currentIndex++;
          updateCurrentConflict();
        }
      }
    } catch (error) {
      if (callbacks.onError) {
        callbacks.onError(error);
      }
    }
  }

  dialog.appendChild(
    el('div', { class: 'dialog-header' }, [
      el('h2', { text: t('resolveConflicts') }),
      el('button', {
        class: 'close-btn',
        'aria-label': t('close'),
        onclick: () => {
          if (callbacks.onCancel) callbacks.onCancel();
          dialog.close();
        },
        innerHTML: '&times;',
      }),
    ]),
  );

  dialog.appendChild(
    el('div', { class: 'dialog-body conflict-resolver-body' }, [
      el('div', { class: 'progress-info' }, [progressText]),

      el('div', { class: 'conflict-resolver-container' }, [
        el('div', { class: 'conflict-sidebar' }, [
          el('h3', { text: t('conflicts') }),
          conflictListEl,
        ]),

        el('div', { class: 'conflict-detail' }),
      ]),
    ]),
  );

  dialog.appendChild(
    el('div', { class: 'dialog-footer' }, [
      el('div', { class: 'button-group' }, [
        el('button', {
          class: 'btn btn-secondary',
          text: t('cancel'),
          onclick: () => {
            if (callbacks.onCancel) callbacks.onCancel();
            dialog.close();
          },
        }),
      ]),
    ]),
  );

  // Initialize first conflict
  updateCurrentConflict();

  return dialog;
}

/**
 * Show conflict resolver dialog.
 * @param {HTMLElement} dialog - Dialog element from createConflictResolver
 */
export function showConflictResolver(dialog) {
  dialog.showModal();
}

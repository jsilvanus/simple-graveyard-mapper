/**
 * Edit history panel for event sourcing.
 * Displays current edits and archived edits per snapshot version.
 */

import { api } from '../api.js';

const OPERATION_ICONS = {
  CREATE: '➕',
  DELETE: '➖',
  MOVE: '➡️',
  UPDATE: '✏️',
};

const OPERATION_LABELS = {
  CREATE: 'Created',
  DELETE: 'Deleted',
  MOVE: 'Moved',
  UPDATE: 'Updated',
};

/**
 * Create the edit history panel.
 * @param {string} graveyardId - Graveyard ID
 * @returns {HTMLElement}
 */
export function createEditHistoryPanel(graveyardId) {
  const panel = document.createElement('div');
  panel.className = 'edit-history-panel';
  panel.style.cssText = `
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
  `;

  // Tab switcher
  const tabs = document.createElement('div');
  tabs.className = 'edit-history-tabs';
  tabs.style.cssText = `
    display: flex;
    gap: 0.5em;
    padding: 0.5em;
    border-bottom: 1px solid var(--line);
    background: var(--panel);
  `;

  const currentTab = document.createElement('button');
  currentTab.className = 'tab-button active';
  currentTab.textContent = 'Current Edits';
  currentTab.style.cssText = `
    padding: 0.4em 0.8em;
    border: 1px solid var(--line);
    background: var(--panel);
    cursor: pointer;
    border-radius: 0.2em;
    font-size: 0.85em;
  `;

  const archivedTab = document.createElement('button');
  archivedTab.className = 'tab-button';
  archivedTab.textContent = 'Archived Edits';
  archivedTab.style.cssText = `
    padding: 0.4em 0.8em;
    border: 1px solid var(--line);
    background: var(--panel);
    cursor: pointer;
    border-radius: 0.2em;
    font-size: 0.85em;
  `;

  tabs.append(currentTab, archivedTab);

  // Content area
  const content = document.createElement('div');
  content.className = 'edit-history-content';
  content.style.cssText = `
    flex: 1;
    overflow-y: auto;
    padding: 0.5em;
  `;

  // Current edits container
  const currentEdits = document.createElement('div');
  currentEdits.className = 'edit-history-current';

  // Archived edits container
  const archivedEdits = document.createElement('div');
  currentEdits.className = 'edit-history-archived';
  archivedEdits.style.display = 'none';

  content.append(currentEdits, archivedEdits);

  panel.append(tabs, content);

  // Load initial data
  loadCurrentEdits(graveyardId, currentEdits);
  loadArchivedEdits(graveyardId, archivedEdits);

  // Tab switching
  currentTab.addEventListener('click', () => {
    currentTab.classList.add('active');
    archivedTab.classList.remove('active');
    currentEdits.style.display = 'block';
    archivedEdits.style.display = 'none';
  });

  archivedTab.addEventListener('click', () => {
    archivedTab.classList.add('active');
    currentTab.classList.remove('active');
    currentEdits.style.display = 'none';
    archivedEdits.style.display = 'block';
  });

  // Auto-refresh current edits every 5 seconds
  const refreshInterval = setInterval(() => {
    loadCurrentEdits(graveyardId, currentEdits);
  }, 5000);

  // Cleanup function
  panel.dispose = () => {
    clearInterval(refreshInterval);
  };

  return panel;
}

/**
 * Load and display current edits.
 * @param {string} graveyardId
 * @param {HTMLElement} container
 */
async function loadCurrentEdits(graveyardId, container) {
  try {
    const response = await api(`/api/graveyard/${graveyardId}/map/history?limit=50&page=0`);

    if (!response.success) {
      showError(container, 'Failed to load edit history');
      return;
    }

    container.innerHTML = '';

    if (response.edits.length === 0) {
      const empty = document.createElement('p');
      empty.style.cssText = `
        color: var(--mute);
        font-size: 0.85em;
        padding: 1em;
      `;
      empty.textContent = 'No edits yet';
      container.append(empty);
      return;
    }

    // Add edit count summary
    const summary = document.createElement('div');
    summary.style.cssText = `
      padding: 0.5em;
      background: var(--bg-alt);
      border-radius: 0.2em;
      margin-bottom: 0.5em;
      font-size: 0.85em;
      color: var(--mute);
    `;
    summary.textContent = `${response.totalEdits} total edits`;
    container.append(summary);

    // Add individual edits
    for (const edit of response.edits) {
      const editEl = createEditElement(edit);
      container.append(editEl);
    }

    // Add checkpoint button if edits > 20
    if (response.totalEdits >= 20) {
      const checkpointBtn = document.createElement('button');
      checkpointBtn.style.cssText = `
        width: 100%;
        padding: 0.5em;
        margin-top: 0.5em;
        background: var(--accent);
        color: white;
        border: none;
        border-radius: 0.2em;
        cursor: pointer;
        font-size: 0.85em;
      `;
      checkpointBtn.textContent = 'Create Checkpoint';
      checkpointBtn.addEventListener('click', () => {
        createCheckpoint(graveyardId, container);
      });
      container.append(checkpointBtn);
    }
  } catch (err) {
    showError(container, `Error: ${err.message}`);
  }
}

/**
 * Load and display archived edits with version dropdown.
 * @param {string} graveyardId
 * @param {HTMLElement} container
 */
async function loadArchivedEdits(graveyardId, container) {
  try {
    // For now, we'll show a placeholder with version selector
    // This will be populated when snapshots exist
    container.innerHTML = '';

    const selector = document.createElement('div');
    selector.style.cssText = `
      padding: 0.5em;
      margin-bottom: 0.5em;
      display: flex;
      flex-direction: column;
      gap: 0.3em;
    `;

    const label = document.createElement('label');
    label.style.cssText = `
      font-size: 0.85em;
      font-weight: bold;
    `;
    label.textContent = 'Select Version:';

    const dropdown = document.createElement('select');
    dropdown.style.cssText = `
      padding: 0.3em;
      font-size: 0.85em;
      border: 1px solid var(--line);
      border-radius: 0.2em;
    `;

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Loading versions...';
    dropdown.append(placeholder);

    selector.append(label, dropdown);
    container.append(selector);

    // Load available versions
    loadVersions(graveyardId, dropdown, container);
  } catch (err) {
    showError(container, `Error: ${err.message}`);
  }
}

/**
 * Load available snapshot versions.
 * @param {string} graveyardId
 * @param {HTMLElement} dropdown
 * @param {HTMLElement} editContainer
 */
async function loadVersions(graveyardId, dropdown, editContainer) {
  try {
    // This endpoint would need to be created to list versions
    // For now, show a message
    dropdown.innerHTML = '';

    const noVersions = document.createElement('option');
    noVersions.value = '';
    noVersions.textContent = 'No archived versions yet';
    noVersions.disabled = true;
    dropdown.append(noVersions);

    const info = document.createElement('p');
    info.style.cssText = `
      color: var(--mute);
      font-size: 0.85em;
      padding: 1em;
    `;
    info.textContent = 'Archived edits appear here after creating checkpoints.';
    editContainer.append(info);
  } catch (err) {
    showError(editContainer, `Error loading versions: ${err.message}`);
  }
}

/**
 * Create a single edit element.
 * @param {Object} edit - Edit data from API
 * @returns {HTMLElement}
 */
function createEditElement(edit) {
  const el = document.createElement('div');
  el.className = 'edit-history-item';
  el.style.cssText = `
    padding: 0.5em;
    margin-bottom: 0.3em;
    background: var(--bg-alt);
    border-left: 3px solid var(--accent);
    border-radius: 0.2em;
    font-size: 0.8em;
  `;

  const header = document.createElement('div');
  header.style.cssText = `
    display: flex;
    align-items: center;
    gap: 0.3em;
    margin-bottom: 0.2em;
  `;

  const icon = document.createElement('span');
  icon.textContent = OPERATION_ICONS[edit.operation] || '•';
  icon.style.fontSize = '0.9em';

  const operationLabel = document.createElement('strong');
  operationLabel.textContent = OPERATION_LABELS[edit.operation] || edit.operation;
  operationLabel.style.cssText = `
    flex: 1;
    color: var(--text);
  `;

  const timestamp = document.createElement('time');
  timestamp.textContent = formatTime(edit.timestamp);
  timestamp.style.cssText = `
    color: var(--mute);
    font-size: 0.75em;
  `;

  header.append(icon, operationLabel, timestamp);

  const element = document.createElement('div');
  element.style.cssText = `
    color: var(--mute);
    padding-left: 1.5em;
    margin-top: 0.2em;
  `;

  if (edit.elementId) {
    const idSpan = document.createElement('code');
    idSpan.style.cssText = `
      background: var(--panel);
      padding: 0.1em 0.3em;
      border-radius: 0.1em;
      font-size: 0.8em;
    `;
    idSpan.textContent = edit.elementId;
    element.append(idSpan);
  }

  el.append(header, element);

  // Add undo button if operation is CREATE, DELETE, or MOVE
  if (['CREATE', 'DELETE', 'MOVE'].includes(edit.operation)) {
    const undoBtn = document.createElement('button');
    undoBtn.style.cssText = `
      margin-top: 0.3em;
      padding: 0.2em 0.5em;
      background: none;
      border: 1px solid var(--line);
      border-radius: 0.1em;
      cursor: pointer;
      font-size: 0.75em;
      color: var(--mute);
    `;
    undoBtn.textContent = 'Undo';
    undoBtn.addEventListener('click', () => {
      undoEdit(edit.id);
    });
    el.append(undoBtn);
  }

  return el;
}

/**
 * Format timestamp for display.
 * @param {string} timestamp - ISO timestamp
 * @returns {string}
 */
function formatTime(timestamp) {
  const date = new Date(timestamp);
  const now = new Date();
  const diff = now - date;

  // Less than a minute
  if (diff < 60000) {
    return 'just now';
  }

  // Less than an hour
  if (diff < 3600000) {
    const mins = Math.floor(diff / 60000);
    return `${mins}m ago`;
  }

  // Less than a day
  if (diff < 86400000) {
    const hours = Math.floor(diff / 3600000);
    return `${hours}h ago`;
  }

  // Show time only
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * Show an error message in the container.
 * @param {HTMLElement} container
 * @param {string} message
 */
function showError(container, message) {
  container.innerHTML = '';
  const error = document.createElement('div');
  error.style.cssText = `
    color: var(--error);
    font-size: 0.85em;
    padding: 1em;
  `;
  error.textContent = message;
  container.append(error);
}

/**
 * Trigger checkpoint creation.
 * @param {string} graveyardId
 * @param {HTMLElement} container
 */
async function createCheckpoint(graveyardId, container) {
  try {
    const response = await api(`/api/graveyard/${graveyardId}/map/checkpoint`, {
      method: 'POST',
    });

    if (response.success) {
      const msg = document.createElement('div');
      msg.style.cssText = `
        background: var(--success);
        color: white;
        padding: 0.5em;
        border-radius: 0.2em;
        margin-bottom: 0.5em;
        font-size: 0.85em;
      `;
      msg.textContent = `✓ Checkpoint created (v${response.newVersionNumber})`;
      container.insertBefore(msg, container.firstChild);

      // Remove after 3 seconds
      setTimeout(() => msg.remove(), 3000);

      // Reload
      loadCurrentEdits(graveyardId, container);
    }
  } catch (err) {
    showError(container, `Checkpoint failed: ${err.message}`);
  }
}

/**
 * Undo a specific edit.
 * @param {number} editId
 */
async function undoEdit(editId) {
  // This would need graveyard context from parent
  console.log(`TODO: Implement undo for edit ${editId}`);
}

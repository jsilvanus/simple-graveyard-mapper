/**
 * Persistent edge controls for the editor's side drawers.
 */

import { t } from '../../shared/i18n/index.js';

export function initializeDrawers({ editorBody, leftPanel, rightPanel, tenant, graveyardId }) {
  // On narrow screens the drawers overlay the map, so they start closed and
  // only one of them is open at a time.
  const narrow =
    typeof globalThis.matchMedia === 'function' &&
    globalThis.matchMedia('(max-width: 768px)').matches;
  let leftExpanded = !narrow;
  let rightExpanded = !narrow;
  let activeRightTab = 'properties';
  let activeLeftTab = 'layers';

  const createToggle = (side, label) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `drawer-edge-toggle ${side}`;
    button.addEventListener('click', () => toggle(side));
    button.setAttribute('aria-label', label);
    return button;
  };

  const leftToggle = createToggle('left', 'Toggle layers panel');
  const rightToggle = createToggle('right', 'Toggle properties panel');

  function update() {
    leftPanel.classList.toggle('collapsed', !leftExpanded);
    rightPanel.classList.toggle('collapsed', !rightExpanded);
    editorBody.classList.toggle('left-collapsed', !leftExpanded);
    editorBody.classList.toggle('right-collapsed', !rightExpanded);
    leftToggle.textContent = leftExpanded ? '◀' : '▶';
    rightToggle.textContent = rightExpanded ? '▶' : '◀';
    leftToggle.setAttribute('aria-expanded', String(leftExpanded));
    rightToggle.setAttribute('aria-expanded', String(rightExpanded));
  }

  function toggle(side) {
    if (side === 'left') leftExpanded = !leftExpanded;
    else rightExpanded = !rightExpanded;
    if (narrow && leftExpanded && rightExpanded) {
      if (side === 'left') rightExpanded = false;
      else leftExpanded = false;
    }
    update();
  }

  editorBody.append(leftToggle, rightToggle);
  update();

  function decorateRightPanel() {
    let header = rightPanel.querySelector('.right-panel-tabs');
    if (!header) {
      header = document.createElement('div');
      header.className = 'right-panel-tabs';
    }
    const properties = document.createElement('button');
    properties.type = 'button';
    properties.className = 'panel-tab';
    properties.textContent = 'Properties';
    const history = document.createElement('button');
    history.type = 'button';
    history.className = 'panel-tab';
    history.textContent = 'History';
    const notes = document.createElement('button');
    notes.type = 'button';
    notes.className = 'panel-tab';
    notes.textContent = t('notes');
    const validation = document.createElement('button');
    validation.type = 'button';
    validation.className = 'panel-tab';
    validation.textContent = 'Tarkistus';

    const showProperties = () => {
      activeRightTab = 'properties';
      properties.classList.add('active');
      history.classList.remove('active');
      notes.classList.remove('active');
      validation.classList.remove('active');
      for (const child of rightPanel.children) {
        if (child !== header) {
          child.style.display = child.classList.contains('right-properties-panel') ? '' : 'none';
        }
      }
    };
    const showHistory = async () => {
      activeRightTab = 'history';
      properties.classList.remove('active');
      history.classList.add('active');
      notes.classList.remove('active');
      validation.classList.remove('active');
      for (const child of rightPanel.children) {
        if (child !== header) child.style.display = 'none';
      }
      let historyPanel = rightPanel.querySelector('.edit-history-panel');
      if (!historyPanel) {
        const { createEditHistoryPanel } = await import('./editHistory.js');
        if (activeRightTab !== 'history') return;
        historyPanel = createEditHistoryPanel(tenant, graveyardId);
        rightPanel.append(historyPanel);
      }
      historyPanel.style.display = '';
    };
    const showNotes = () => {
      activeRightTab = 'notes';
      properties.classList.remove('active');
      history.classList.remove('active');
      notes.classList.add('active');
      validation.classList.remove('active');
      for (const child of rightPanel.children) {
        if (child !== header) {
          child.style.display = child.classList.contains('notes-panel') ? '' : 'none';
        }
      }
    };
    const showValidation = () => {
      activeRightTab = 'validation';
      properties.classList.remove('active');
      history.classList.remove('active');
      notes.classList.remove('active');
      validation.classList.add('active');
      for (const child of rightPanel.children) {
        if (child !== header) {
          child.style.display = child.classList.contains('validation-panel') ? '' : 'none';
        }
      }
    };

    properties.addEventListener('click', showProperties);
    history.addEventListener('click', () => void showHistory());
    notes.addEventListener('click', showNotes);
    validation.addEventListener('click', showValidation);
    header.replaceChildren(properties, history, notes, validation);
    if (!header.parentElement) rightPanel.prepend(header);
    if (activeRightTab === 'history') void showHistory();
    else if (activeRightTab === 'notes') showNotes();
    else if (activeRightTab === 'validation') showValidation();
    else showProperties();
  }

  function decorateLeftPanel() {
    let header = leftPanel.querySelector('.left-panel-tabs');
    if (!header) {
      header = document.createElement('div');
      header.className = 'left-panel-tabs';
    }

    const tabs = [
      ['layers', 'Tasot'],
      ['background', 'Taustakuvat'],
      ['commands', 'Komennot'],
    ].map(([id, label]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'panel-tab';
      button.dataset.leftTab = id;
      button.textContent = label;
      return button;
    });

    const show = (id) => {
      activeLeftTab = id;
      for (const tab of tabs) tab.classList.toggle('active', tab.dataset.leftTab === id);
      for (const child of leftPanel.children) {
        if (child === header) continue;
        child.style.display = child.classList.contains(`left-${childClassName(id)}-panel`)
          ? ''
          : 'none';
      }
    };
    const childClassName = (id) =>
      id === 'layers' ? 'layers' : id === 'background' ? 'background' : 'commands';

    tabs.forEach((tab) => tab.addEventListener('click', () => show(tab.dataset.leftTab)));
    header.replaceChildren(...tabs);
    if (!header.parentElement) leftPanel.prepend(header);
    show(activeLeftTab);
  }

  return {
    toggleLeftPanel: () => toggle('left'),
    toggleRightPanel: () => toggle('right'),
    decorateRightPanel,
    decorateLeftPanel,
    dispose() {
      rightPanel.querySelector('.edit-history-panel')?.dispose?.();
      leftToggle.remove();
      rightToggle.remove();
    },
  };
}

export function markPanelsAsDrawers(leftPanel, rightPanel) {
  leftPanel.classList.add('drawer-panel');
  rightPanel.classList.add('drawer-panel');
}

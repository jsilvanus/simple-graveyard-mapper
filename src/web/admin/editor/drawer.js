/**
 * Drawer management for the editor UI.
 * Provides collapsible drawers for layers (left), tools (top), and tabbed panels (right).
 * Right panel can switch between properties and edit history.
 */

/**
 * Initialize drawer toggles for the editor.
 * @param {Object} elements - { toolbar, editorBody, leftPanel, rightPanel, graveyardId }
 * @returns {{ toggleToolbar: () => void, toggleLeftPanel: () => void, toggleRightPanel: () => void, getRightPanel: () => HTMLElement }}
 */
export function initializeDrawers(elements) {
  const { toolbar, editorBody, leftPanel, rightPanel, graveyardId } = elements;

  let toolbarExpanded = true;
  let leftPanelExpanded = true;
  let rightPanelExpanded = true;

  function createToggleButton(label, icon, initialState, onToggle) {
    const btn = document.createElement('button');
    btn.className = 'drawer-toggle';
    btn.setAttribute('aria-pressed', String(initialState));
    btn.setAttribute('aria-label', label);
    btn.textContent = icon;
    btn.addEventListener('click', () => {
      onToggle();
      btn.setAttribute('aria-pressed', String(!initialState));
    });
    return btn;
  }

  function toggleToolbar() {
    toolbarExpanded = !toolbarExpanded;
    toolbar.classList.toggle('drawer-collapsed');
  }

  function toggleLeftPanel() {
    leftPanelExpanded = !leftPanelExpanded;
    leftPanel.classList.toggle('collapsed');
    editorBody.classList.toggle('left-collapsed');
  }

  function toggleRightPanel() {
    rightPanelExpanded = !rightPanelExpanded;
    rightPanel.classList.toggle('collapsed');
    editorBody.classList.toggle('right-collapsed');
  }

  function addToolbarControls() {
    const spacer = toolbar.querySelector('.spacer');
    if (!spacer) return;

    const controls = document.createElement('div');
    controls.className = 'drawer-controls';
    controls.style.display = 'flex';
    controls.style.gap = '0.3em';
    controls.style.alignItems = 'center';

    const toolsToggle = createToggleButton('Toggle tools', '☰', toolbarExpanded, toggleToolbar);
    const layersToggle = createToggleButton(
      'Toggle layers',
      '◀',
      leftPanelExpanded,
      toggleLeftPanel,
    );
    const propsToggle = createToggleButton(
      'Toggle properties',
      '▶',
      rightPanelExpanded,
      toggleRightPanel,
    );

    controls.append(toolsToggle, layersToggle, propsToggle);
    spacer.parentNode.insertBefore(controls, spacer.nextSibling);
  }

  function addPanelHeaders() {
    addPanelHeader(leftPanel, 'Layers', toggleLeftPanel);
    addRightPanelHeaders(rightPanel, graveyardId);
  }

  function addPanelHeader(panel, title, onClose) {
    const header = document.createElement('div');
    header.style.cssText = `
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.4em;
      margin: -0.6em -0.6em 0.4em -0.6em;
      border-bottom: 1px solid var(--line);
      background: var(--panel);
    `;

    const titleEl = document.createElement('strong');
    titleEl.textContent = title;
    titleEl.style.fontSize = '0.9em';

    const closeBtn = document.createElement('button');
    closeBtn.className = 'drawer-toggle';
    closeBtn.style.width = '24px';
    closeBtn.style.height = '24px';
    closeBtn.setAttribute('aria-label', `Close ${title}`);
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', onClose);

    header.append(titleEl, closeBtn);
    panel.insertBefore(header, panel.firstChild);
  }

  function addRightPanelHeaders(panel, graveyardId) {
    const header = document.createElement('div');
    header.style.cssText = `
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.4em;
      margin: -0.6em -0.6em 0.4em -0.6em;
      border-bottom: 1px solid var(--line);
      background: var(--panel);
    `;

    // Tabs for switching between properties and edit history
    const tabs = document.createElement('div');
    tabs.className = 'right-panel-tabs';
    tabs.style.cssText = `
      display: flex;
      gap: 0.3em;
      flex: 1;
    `;

    const propsTab = document.createElement('button');
    propsTab.textContent = 'Properties';
    propsTab.className = 'panel-tab active';
    propsTab.style.cssText = `
      padding: 0.2em 0.5em;
      border: none;
      background: transparent;
      border-bottom: 2px solid var(--accent);
      cursor: pointer;
      font-size: 0.8em;
      color: var(--text);
    `;

    const historyTab = document.createElement('button');
    historyTab.textContent = 'History';
    historyTab.className = 'panel-tab';
    historyTab.style.cssText = `
      padding: 0.2em 0.5em;
      border: none;
      background: transparent;
      border-bottom: 2px solid transparent;
      cursor: pointer;
      font-size: 0.8em;
      color: var(--mute);
    `;

    tabs.append(propsTab, historyTab);
    header.append(tabs);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'drawer-toggle';
    closeBtn.style.width = '24px';
    closeBtn.style.height = '24px';
    closeBtn.setAttribute('aria-label', 'Close Properties');
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', toggleRightPanel);

    header.append(closeBtn);
    panel.insertBefore(header, panel.firstChild);

    // Store references to toggle between views
    panel._propsTab = propsTab;
    panel._historyTab = historyTab;
    panel._graveyardId = graveyardId;

    // Tab switching functionality
    propsTab.addEventListener('click', () => {
      propsTab.style.borderBottomColor = 'var(--accent)';
      propsTab.style.color = 'var(--text)';
      historyTab.style.borderBottomColor = 'transparent';
      historyTab.style.color = 'var(--mute)';
      showPropertiesTab(panel);
    });

    historyTab.addEventListener('click', () => {
      historyTab.style.borderBottomColor = 'var(--accent)';
      historyTab.style.color = 'var(--text)';
      propsTab.style.borderBottomColor = 'transparent';
      propsTab.style.color = 'var(--mute)';
      showHistoryTab(panel, graveyardId);
    });
  }

  function showPropertiesTab(panel) {
    const header = panel.querySelector('.right-panel-tabs')?.parentElement;
    if (!header) return;

    const historyPanel = panel.querySelector('.edit-history-panel');
    if (historyPanel) {
      historyPanel.style.display = 'none';
    }

    // Show original properties content
    for (const child of panel.children) {
      if (child !== header && !child.classList.contains('edit-history-panel')) {
        child.style.display = '';
      }
    }
  }

  function showHistoryTab(panel, graveyardId) {
    const header = panel.querySelector('.right-panel-tabs')?.parentElement;
    if (!header) return;

    // Hide original properties content
    for (const child of panel.children) {
      if (child !== header && !child.classList.contains('edit-history-panel')) {
        child.style.display = 'none';
      }
    }

    // Show or create edit history panel
    let historyPanel = panel.querySelector('.edit-history-panel');
    if (!historyPanel) {
      // Lazy-load the editHistory module
      import('./editHistory.js').then(({ createEditHistoryPanel }) => {
        historyPanel = createEditHistoryPanel(graveyardId);
        panel.append(historyPanel);
      });
    } else {
      historyPanel.style.display = '';
    }
  }

  addToolbarControls();
  addPanelHeaders();

  return {
    toggleToolbar,
    toggleLeftPanel,
    toggleRightPanel,
    getRightPanel: () => rightPanel,
  };
}

/**
 * Mark panels as drawer panels (for styling).
 * @param {HTMLElement} leftPanel
 * @param {HTMLElement} rightPanel
 */
export function markPanelsAsDrawers(leftPanel, rightPanel) {
  leftPanel.classList.add('drawer-panel');
  rightPanel.classList.add('drawer-panel');
}

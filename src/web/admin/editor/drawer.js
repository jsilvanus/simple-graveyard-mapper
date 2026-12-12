/**
 * Drawer management for the editor UI.
 * Provides collapsible drawers for layers (left), tools (top), and properties (right).
 */

/**
 * Initialize drawer toggles for the editor.
 * @param {Object} elements - { toolbar, editorBody, leftPanel, rightPanel }
 * @returns {{ toggleToolbar: () => void, toggleLeftPanel: () => void, toggleRightPanel: () => void }}
 */
export function initializeDrawers(elements) {
  const { toolbar, editorBody, leftPanel, rightPanel } = elements;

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
    const layersToggle = createToggleButton('Toggle layers', '◀', leftPanelExpanded, toggleLeftPanel);
    const propsToggle = createToggleButton('Toggle properties', '▶', rightPanelExpanded, toggleRightPanel);

    controls.append(toolsToggle, layersToggle, propsToggle);
    spacer.parentNode.insertBefore(controls, spacer.nextSibling);
  }

  function addPanelHeaders() {
    addPanelHeader(leftPanel, 'Layers', toggleLeftPanel);
    addPanelHeader(rightPanel, 'Properties', toggleRightPanel);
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

  addToolbarControls();
  addPanelHeaders();

  return {
    toggleToolbar,
    toggleLeftPanel,
    toggleRightPanel,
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

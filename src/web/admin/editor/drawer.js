/**
 * Persistent edge controls for the editor's side drawers.
 */

export function initializeDrawers({ editorBody, leftPanel, rightPanel, graveyardId }) {
  let leftExpanded = true;
  let rightExpanded = true;
  let activeRightTab = 'properties';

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
    update();
  }

  editorBody.append(leftToggle, rightToggle);
  update();

  function decorateRightPanel() {
    const header = document.createElement('div');
    header.className = 'right-panel-tabs';
    const properties = document.createElement('button');
    properties.type = 'button';
    properties.className = 'panel-tab';
    properties.textContent = 'Properties';
    const history = document.createElement('button');
    history.type = 'button';
    history.className = 'panel-tab';
    history.textContent = 'History';

    const showProperties = () => {
      activeRightTab = 'properties';
      properties.classList.add('active');
      history.classList.remove('active');
      for (const child of rightPanel.children) {
        if (child !== header) child.style.display = child.classList.contains('edit-history-panel') ? 'none' : '';
      }
    };
    const showHistory = async () => {
      activeRightTab = 'history';
      properties.classList.remove('active');
      history.classList.add('active');
      for (const child of rightPanel.children) {
        if (child !== header) child.style.display = 'none';
      }
      let historyPanel = rightPanel.querySelector('.edit-history-panel');
      if (!historyPanel) {
        const { createEditHistoryPanel } = await import('./editHistory.js');
        if (activeRightTab !== 'history') return;
        historyPanel = createEditHistoryPanel(graveyardId);
        rightPanel.append(historyPanel);
      }
      historyPanel.style.display = '';
    };

    properties.addEventListener('click', showProperties);
    history.addEventListener('click', () => void showHistory());
    header.append(properties, history);
    rightPanel.prepend(header);
    if (activeRightTab === 'history') void showHistory();
    else showProperties();
  }

  return {
    toggleLeftPanel: () => toggle('left'),
    toggleRightPanel: () => toggle('right'),
    decorateRightPanel,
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

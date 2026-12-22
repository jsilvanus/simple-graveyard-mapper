/**
 * Export dialog for sigma file download.
 * Modal UI for configuring export options (type, backgrounds, edit history).
 */
import { api, apiUrl } from '../api.js';

/**
 * Create export dialog element.
 *
 * @param {string} mapBase - Map API prefix, from mapPath(tenant, graveyard)
 * @param {string} _graveyardName - Display name
 * @returns {HTMLElement} Dialog element
 */
export function createExportDialog(mapBase, _graveyardName) {
  const dialog = document.createElement('dialog');
  dialog.className = 'export-dialog modal-dialog';

  // Export options state
  const options = {
    export_type: 'full',
    include_backgrounds: true,
    include_edit_log: true,
    edit_log_depth: 100,
    selective_export: false,
    element_types: {
      graves: true,
      sections: true,
      rows: true,
      features: true,
    },
    area_selection: null, // { x, y, width, height } if set
  };

  /**
   * Update the export dialog with area selection info.
   * Called by spatial selection when bounds change.
   * @param {Object} bounds - { x, y, width, height }
   * @param {number} count - Number of selected elements
   */
  dialog.updateAreaSelection = function (bounds, count) {
    if (!this.areaSection) return; // Not yet initialized
    if (bounds && count > 0) {
      options.area_selection = bounds;
      this.areaStats.textContent = `${count} element${count !== 1 ? 's' : ''} selected (${bounds.width.toFixed(1)} × ${bounds.height.toFixed(1)} units)`;
      this.areaSection.style.display = 'block';
      updatePreview();
    }
  };

  /**
   * Clear area selection from the dialog.
   */
  dialog.clearAreaSelection = function () {
    options.area_selection = null;
    if (this.areaSection) {
      this.areaSection.style.display = 'none';
    }
  };

  // Build form using DOM API to avoid JSX parser issues
  const form = document.createElement('form');
  form.className = 'export-form';

  // Header
  const header = document.createElement('header');
  header.className = 'modal-header';
  const title = document.createElement('h2');
  title.textContent = 'Export Graveyard Map';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'close-btn';
  closeBtn.setAttribute('aria-label', 'Close');
  closeBtn.textContent = '✕';
  header.appendChild(title);
  header.appendChild(closeBtn);

  // Content section
  const content = document.createElement('section');
  content.className = 'export-content';

  // Export Type section
  const typeSection = document.createElement('div');
  typeSection.className = 'export-section';
  const typeTitle = document.createElement('h3');
  typeTitle.textContent = 'Export Type';
  const optionGroup = document.createElement('div');
  optionGroup.className = 'option-group';

  const fullLabel = document.createElement('label');
  const fullRadio = document.createElement('input');
  fullRadio.type = 'radio';
  fullRadio.name = 'export_type';
  fullRadio.value = 'full';
  fullRadio.checked = true;
  const fullSpan = document.createElement('span');
  fullSpan.textContent = 'Full Export (complete map with all data)';
  fullLabel.appendChild(fullRadio);
  fullLabel.appendChild(fullSpan);

  const partialLabel = document.createElement('label');
  const partialRadio = document.createElement('input');
  partialRadio.type = 'radio';
  partialRadio.name = 'export_type';
  partialRadio.value = 'partial';
  const partialSpan = document.createElement('span');
  partialSpan.textContent = 'Partial Export (map geometry only)';
  partialLabel.appendChild(partialRadio);
  partialLabel.appendChild(partialSpan);

  optionGroup.appendChild(fullLabel);
  optionGroup.appendChild(partialLabel);
  typeSection.appendChild(typeTitle);
  typeSection.appendChild(optionGroup);

  // Content Options section
  const contentSection = document.createElement('div');
  contentSection.className = 'export-section';
  const contentTitle = document.createElement('h3');
  contentTitle.textContent = 'Content Options';
  const checkboxGroup = document.createElement('div');
  checkboxGroup.className = 'checkbox-group';

  const bgLabel = document.createElement('label');
  const bgCheckbox = document.createElement('input');
  bgCheckbox.type = 'checkbox';
  bgCheckbox.id = 'include-backgrounds';
  bgCheckbox.name = 'include_backgrounds';
  bgCheckbox.checked = true;
  const bgSpan = document.createElement('span');
  bgSpan.textContent = 'Include Background Photos & Tilesets';
  bgLabel.appendChild(bgCheckbox);
  bgLabel.appendChild(bgSpan);

  const logLabel = document.createElement('label');
  const logCheckbox = document.createElement('input');
  logCheckbox.type = 'checkbox';
  logCheckbox.id = 'include-edit-log';
  logCheckbox.name = 'include_edit_log';
  logCheckbox.checked = true;
  const logSpan = document.createElement('span');
  logSpan.textContent = 'Include Edit History';
  logLabel.appendChild(logCheckbox);
  logLabel.appendChild(logSpan);

  checkboxGroup.appendChild(bgLabel);
  checkboxGroup.appendChild(logLabel);
  contentSection.appendChild(contentTitle);
  contentSection.appendChild(checkboxGroup);

  // Edit History Depth section
  const historySection = document.createElement('div');
  historySection.className = 'export-section edit-history-section';
  historySection.style.display = 'none';
  const historyTitle = document.createElement('h3');
  historyTitle.textContent = 'Edit History Depth';
  const sliderGroup = document.createElement('div');
  sliderGroup.className = 'slider-group';

  const slider = document.createElement('input');
  slider.type = 'range';
  slider.name = 'edit_log_depth';
  slider.min = '0';
  slider.max = '500';
  slider.value = '100';
  slider.className = 'edit-depth-slider';

  const sliderInfo = document.createElement('div');
  sliderInfo.className = 'slider-info';
  const depthValue = document.createElement('span');
  depthValue.className = 'edit-depth-value';
  depthValue.textContent = '100';
  const depthHint = document.createElement('span');
  depthHint.className = 'edit-depth-hint';
  depthHint.textContent = ' (0 = none, 500 = all)';
  sliderInfo.appendChild(depthValue);
  sliderInfo.appendChild(document.createTextNode(' edits'));
  sliderInfo.appendChild(depthHint);

  const historyHint = document.createElement('small');
  historyHint.textContent = 'Recent edits are included first. 0 to exclude history entirely.';

  sliderGroup.appendChild(slider);
  sliderGroup.appendChild(sliderInfo);
  historySection.appendChild(historyTitle);
  historySection.appendChild(sliderGroup);
  historySection.appendChild(historyHint);

  // Element Type Filtering section
  const filterSection = document.createElement('div');
  filterSection.className = 'export-section element-filter-section';
  const filterTitle = document.createElement('h3');
  filterTitle.textContent = 'Selective Export';
  const filterLabel = document.createElement('label');
  filterLabel.style.marginBottom = '1rem';
  const filterCheckbox = document.createElement('input');
  filterCheckbox.type = 'checkbox';
  filterCheckbox.name = 'selective_export';
  filterCheckbox.checked = false;
  const filterSpan = document.createElement('span');
  filterSpan.textContent = 'Filter elements by type (export only selected)';
  filterLabel.appendChild(filterCheckbox);
  filterLabel.appendChild(filterSpan);

  const elementTypesGroup = document.createElement('div');
  elementTypesGroup.className = 'element-types-group';
  elementTypesGroup.style.display = 'none';
  elementTypesGroup.style.paddingLeft = '2rem';

  const elementTypes = [
    { name: 'graves', label: 'Graves' },
    { name: 'sections', label: 'Sections' },
    { name: 'rows', label: 'Rows' },
    { name: 'features', label: 'Features' },
  ];

  elementTypes.forEach(({ name, label }) => {
    const elemLabel = document.createElement('label');
    elemLabel.style.display = 'block';
    elemLabel.style.marginBottom = '0.5rem';
    const elemCheckbox = document.createElement('input');
    elemCheckbox.type = 'checkbox';
    elemCheckbox.name = `element_type_${name}`;
    elemCheckbox.dataset.elementType = name;
    elemCheckbox.checked = true;
    const elemSpan = document.createElement('span');
    elemSpan.textContent = label;
    elemLabel.appendChild(elemCheckbox);
    elemLabel.appendChild(elemSpan);
    elementTypesGroup.appendChild(elemLabel);
  });

  filterSection.appendChild(filterTitle);
  filterSection.appendChild(filterLabel);
  filterSection.appendChild(elementTypesGroup);

  // Area Selection Info section (shown when area is selected)
  const areaSection = document.createElement('div');
  areaSection.className = 'export-section area-selection-section';
  areaSection.style.display = 'none';

  const areaInfo = document.createElement('div');
  areaInfo.className = 'area-selection-info';

  const areaTitle = document.createElement('strong');
  areaTitle.textContent = 'Area Selection Active: ';

  const areaStats = document.createElement('span');
  areaStats.className = 'area-stats';

  const clearAreaBtn = document.createElement('button');
  clearAreaBtn.type = 'button';
  clearAreaBtn.className = 'btn-secondary clear-area-btn';
  clearAreaBtn.style.padding = '0.25em 0.5em';
  clearAreaBtn.style.fontSize = '0.9em';
  clearAreaBtn.textContent = 'Clear Selection';
  clearAreaBtn.addEventListener('click', () => {
    // Notify the selection module to clear
    const event = new CustomEvent('clearAreaSelection');
    document.dispatchEvent(event);
    // Clear from dialog
    areaSection.style.display = 'none';
    options.area_selection = null;
    updatePreview();
  });

  areaInfo.appendChild(areaTitle);
  areaInfo.appendChild(areaStats);
  areaInfo.appendChild(document.createElement('br'));
  areaInfo.appendChild(clearAreaBtn);

  areaSection.appendChild(areaInfo);

  // Store references for updateAreaSelection method
  dialog.areaSection = areaSection;
  dialog.areaStats = areaStats;

  // Preview section
  const preview = document.createElement('div');
  preview.className = 'export-preview';
  const previewItem = document.createElement('div');
  previewItem.className = 'preview-item';
  const previewLabel = document.createElement('span');
  previewLabel.className = 'preview-label';
  previewLabel.textContent = 'Estimated File Size:';
  const previewValue = document.createElement('span');
  previewValue.className = 'preview-value loading';
  previewValue.textContent = 'Calculating...';
  previewItem.appendChild(previewLabel);
  previewItem.appendChild(previewValue);
  preview.appendChild(previewItem);

  // Info section
  const info = document.createElement('div');
  info.className = 'export-info';
  const infoTitle = document.createElement('strong');
  infoTitle.textContent = 'Note: ';
  const infoText = document.createTextNode('Export creates a .sigma file containing:');
  const infoList = document.createElement('ul');
  const items = [
    'SVG map geometry and elements',
    'Background tilesets and photos (if selected)',
    'Edit history timeline (if selected)',
    'Metadata and format specifications',
  ];
  items.forEach((item) => {
    const li = document.createElement('li');
    li.textContent = item;
    infoList.appendChild(li);
  });
  info.appendChild(infoTitle);
  info.appendChild(infoText);
  info.appendChild(infoList);

  // Add sections to content
  content.appendChild(typeSection);
  content.appendChild(contentSection);
  content.appendChild(historySection);
  content.appendChild(filterSection);
  content.appendChild(areaSection);
  content.appendChild(preview);
  content.appendChild(info);

  // Footer
  const footer = document.createElement('footer');
  footer.className = 'modal-footer';
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn-secondary cancel-btn';
  cancelBtn.textContent = 'Cancel';
  const exportBtn = document.createElement('button');
  exportBtn.type = 'submit';
  exportBtn.className = 'btn-primary export-btn';
  exportBtn.disabled = true;
  const exportText = document.createElement('span');
  exportText.className = 'btn-text';
  exportText.textContent = 'Export';
  const spinner = document.createElement('span');
  spinner.className = 'btn-spinner';
  spinner.style.display = 'none';
  spinner.textContent = '⟳';
  exportBtn.appendChild(exportText);
  exportBtn.appendChild(spinner);
  footer.appendChild(cancelBtn);
  footer.appendChild(exportBtn);

  // Assemble form
  form.appendChild(header);
  form.appendChild(content);
  form.appendChild(footer);
  dialog.appendChild(form);

  // Update preview on option changes
  async function updatePreview() {
    try {
      previewValue.textContent = 'Calculating...';
      previewValue.className = 'preview-value loading';

      const result = await api(`${mapBase}export-preview`, {
        method: 'GET',
        query: {
          edit_log_depth: options.edit_log_depth,
          include_backgrounds: options.include_backgrounds ? 'true' : 'false',
        },
      });

      if (result.success) {
        previewValue.textContent = result.formatted_size;
        previewValue.className = 'preview-value';
      } else {
        previewValue.textContent = 'Unable to estimate';
        previewValue.className = 'preview-value error';
      }
    } catch (err) {
      previewValue.textContent = 'Error calculating';
      previewValue.className = 'preview-value error';
      console.error('Preview error:', err);
    }
  }

  // Show/hide edit history options
  function updateEditHistoryVisibility() {
    historySection.style.display = options.include_edit_log ? 'block' : 'none';
  }

  // Update element type selections
  function updateElementTypeSelections() {
    form.querySelectorAll('input[data-element-type]').forEach((checkbox) => {
      const elementType = checkbox.dataset.elementType;
      options.element_types[elementType] = checkbox.checked;
    });
    updatePreview();
  }

  // Event listeners
  form.querySelectorAll('input[name="export_type"]').forEach((radio) => {
    radio.addEventListener('change', (e) => {
      options.export_type = e.target.value;
      updatePreview();
    });
  });

  form.querySelectorAll('input[name="include_backgrounds"]').forEach((checkbox) => {
    checkbox.addEventListener('change', (e) => {
      options.include_backgrounds = e.checked;
      updatePreview();
    });
  });

  logCheckbox.addEventListener('change', (e) => {
    options.include_edit_log = e.checked;
    updateEditHistoryVisibility();
    updatePreview();
  });

  slider.addEventListener('input', (e) => {
    options.edit_log_depth = parseInt(e.target.value);
    depthValue.textContent = options.edit_log_depth;
    updatePreview();
  });

  // Selective export toggle
  filterCheckbox.addEventListener('change', (e) => {
    options.selective_export = e.checked;
    elementTypesGroup.style.display = e.checked ? 'block' : 'none';
    updateElementTypeSelections();
  });

  // Element type checkboxes
  form.querySelectorAll('input[data-element-type]').forEach((checkbox) => {
    checkbox.addEventListener('change', () => {
      updateElementTypeSelections();
    });
  });

  // Listen for spatial selection changes from the editor
  document.addEventListener('areaSelectionChanged', (e) => {
    if (e.detail && e.detail.bounds && e.detail.count > 0) {
      options.area_selection = e.detail.bounds;
      const bounds = e.detail.bounds;
      const stats = `${e.detail.count} element${e.detail.count !== 1 ? 's' : ''} selected (${bounds.width.toFixed(1)} × ${bounds.height.toFixed(1)} units)`;
      areaStats.textContent = stats;
      areaSection.style.display = 'block';
      updatePreview();
    }
  });

  // Listen for clear events
  document.addEventListener('areaSelectionCleared', () => {
    options.area_selection = null;
    areaSection.style.display = 'none';
    updatePreview();
  });

  closeBtn.addEventListener('click', () => dialog.close());
  cancelBtn.addEventListener('click', () => dialog.close());

  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    // Disable and show spinner
    exportBtn.disabled = true;
    exportText.style.display = 'none';
    spinner.style.display = 'inline';

    try {
      // Send export request as blob
      const response = await fetch(apiUrl(`${mapBase}export`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(options),
      });

      if (!response.ok) {
        throw new Error(`Export failed: ${response.statusText}`);
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `graveyard-${Date.now()}.sigma`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      dialog.close();
    } catch (err) {
      previewValue.textContent = 'Export failed';
      previewValue.className = 'preview-value error';
      console.error('Export error:', err);
      exportBtn.disabled = false;
      exportText.style.display = 'inline';
      spinner.style.display = 'none';
    }
  });

  // Initial preview and visibility
  updateEditHistoryVisibility();
  updatePreview();

  // Enable export button when ready
  setTimeout(() => {
    exportBtn.disabled = false;
  }, 500);

  return dialog;
}

/**
 * Show export dialog in page.
 *
 * @param {string} mapBase - Map API prefix, from mapPath(tenant, graveyard)
 * @param {string} graveyardName - Display name
 */
export function showExportDialog(mapBase, graveyardName) {
  const dialog = createExportDialog(mapBase, graveyardName);
  document.body.appendChild(dialog);
  dialog.showModal();
}

/**
 * Add export button to toolbar.
 *
 * @param {HTMLElement} toolbar - Toolbar element
 * @param {string} mapBase - Map API prefix, from mapPath(tenant, graveyard)
 * @param {string} graveyardName - Display name
 */
export function addExportButton(toolbar, mapBase, graveyardName) {
  const exportBtn = document.createElement('button');
  exportBtn.id = 'export-btn';
  exportBtn.className = 'toolbar-btn';
  exportBtn.setAttribute('aria-label', 'Export map as sigma file');
  exportBtn.title = 'Export map as sigma file';
  exportBtn.innerHTML = '⬇️ Export';

  exportBtn.addEventListener('click', () => {
    showExportDialog(mapBase, graveyardName);
  });

  toolbar.appendChild(exportBtn);
}

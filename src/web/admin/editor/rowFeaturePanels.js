/**
 * Side panels for the P7 tools: the line row, grave point and feature forms
 * shown while drawing, and the edit panels for selected rows and features.
 * Geometry goes through lineOps.js commands (undoable); feature rows go
 * through the features API.
 */

import { api, ApiError, mapPath } from '../api.js';
import { t } from '../../shared/i18n/index.js';
import { SVG_NAMESPACE } from '../../../shared/svg/schema.js';
import {
  createFeatureElementCommand,
  createGravePointCommand,
  createMultiRowsCommand,
  createRowCommand,
  flipRowCommand,
  rotateRowEdgesCommand,
  setEntryEdgeCommand,
  setHeadstoneEdgeCommand,
  validateEdgeSelection,
  sectionAt,
  setFeatureNameCommand,
  splitRowCommand,
} from '../core/lineOps.js';
import {
  removeElementCommand,
  setAttributesCommand,
  snapNearbyCornersCommand,
} from '../core/editOps.js';
import { setColorCommand } from '../core/colorOps.js';
import { convertToPolygonTypeCommand, convertToPolylineTypeCommand } from '../core/typeOps.js';
import { formatBezierPath } from '../core/geometry.js';
import { serializeRoadProfile } from '../core/roadGeometry.js';
import { moveAvailability, reorderPlan } from './photoOrder.js';
import { pointInPolygon } from '../../../shared/svg/geometry.js';
import { walkElements } from '../../../shared/svg/xml.js';

/** @param {string} tag @param {Record<string, any>} [attrs] @param {any[]} [children] */
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, String(v));
  }
  for (const c of children) node.append(c);
  return node;
}

/** Feature kinds the editor offers, with the tool shape each one draws. */
export const FEATURE_TOOL_KINDS = [
  { kind: 'building', labelKey: 'kindBuilding', shape: 'polygon' },
  { kind: 'area', labelKey: 'kindArea', shape: 'polygon' },
  { kind: 'note', labelKey: 'kindNote', shape: 'polygon' },
  { kind: 'tree', labelKey: 'kindTree', shape: 'point' },
  { kind: 'statue', labelKey: 'kindStatue', shape: 'point' },
  { kind: 'waterSource', labelKey: 'kindWaterSource', shape: 'point' },
  { kind: 'trashCan', labelKey: 'kindTrashCan', shape: 'point' },
  { kind: 'infoScreen', labelKey: 'kindInfoScreen', shape: 'point' },
];

/**
 * @param {{
 *   doc: () => any,
 *   base: string,
 *   tool: () => string,
 *   featureKind: () => string,
 *   draft: () => { x: number, y: number }[] | null,
 *   pendingPoint: () => { x: number, y: number } | null,
 *   pendingGrave: () => { x: number, y: number } | null,
 *   features: () => any[],
 *   commit: (cmd: any) => void,
 *   canWrite: boolean,
 *   refreshFeatures: () => Promise<void>,
 *   afterChange: (opts?: { selection?: string | null, clearDraft?: boolean }) => void,
 *   showBanner: (text: string) => void,
 *   resolveId: (doc: any, ref: string) => any,
 * }} deps
 */
export function createRowFeaturePanels(deps) {
  const { base, canWrite, showBanner } = deps;
  const assetUrl = (id) => new URL(`../api/admin/${base}assets/${id}`, location.href).href;

  /** Form shown while a draft is open (after drawing a row, a feature or a grave point). */
  function draftForm() {
    const tool = deps.tool();
    if (tool === 'line' || tool === 'pair') return rowForm(tool === 'pair');
    if (tool === 'wand') {
      const prop = deps.wandProposal?.();
      return rowForm(Boolean(prop?.isPair), prop?.graveCount ?? null);
    }
    if (tool === 'grave') return graveForm();
    if (tool === 'feature') return featureForm(deps.featureKind(), null);
    if (tool === 'roadwand') return roadForm(false);
    if (tool === 'road' || tool === 'pathway') return roadForm(tool === 'pathway');
    return null;
  }

  function rowForm(pair, initialGraveCount = null) {
    const points = deps.draft();
    const guess = points?.length ? (sectionAt(deps.doc(), points[0]) ?? '') : '';
    const section = el('input', {
      type: 'text',
      value: guess,
      maxlength: '40',
      'aria-label': t('rowSection'),
    });
    const line = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      value: '1',
      'aria-label': t('rowLine'),
    });
    const rowsCount = el('input', {
      type: 'number',
      min: '1',
      max: '50',
      step: '1',
      value: pair ? '2' : '1',
      'aria-label': t('rowCountSplit'),
    });
    const gravesPerRow = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      value: initialGraveCount ? String(initialGraveCount) : '',
      'aria-label': t('rowGravesPerRow'),
    });
    const msg = el('p', { class: 'error', role: 'alert' });
    return el(
      'form',
      {
        onsubmit: (e) => {
          e.preventDefault();
          const sec = section.value.trim();
          const num = Number(line.value);
          const countVal = Math.floor(Number(rowsCount.value || 1));
          const graveVal = gravesPerRow.value.trim()
            ? Math.floor(Number(gravesPerRow.value))
            : null;
          if (!sec) return (msg.textContent = t('rowNeedsSection'));
          if (!Number.isInteger(num) || num < 1) return (msg.textContent = t('rowNeedsNumber'));
          if (!Number.isInteger(countVal) || countVal < 1 || countVal > 50) {
            return (msg.textContent = t('rowNeedsNumber'));
          }
          try {
            if (pair && countVal === 2) {
              const create = createRowCommand(deps.doc(), { section: sec, line: num, points });
              deps.commit(create);
              deps.commit(splitRowCommand(deps.doc(), create.id));
              if (Number.isInteger(graveVal) && graveVal >= 1) {
                for (const side of ['a', 'b']) {
                  deps.commit(
                    setAttributesCommand(
                      deps.doc(),
                      `l-${sec}-${num}-${side}`,
                      { 'data-grave-count': String(graveVal) },
                      t('rowCount'),
                    ),
                  );
                }
              }
              deps.afterChange({ selection: `l-${sec}-${num}-a`, clearDraft: true });
            } else if (countVal > 1) {
              const multi = createMultiRowsCommand(deps.doc(), {
                section: sec,
                startLine: num,
                rowCount: countVal,
                graveCount: graveVal,
                points,
              });
              deps.commit(multi);
              deps.afterChange({ selection: multi.firstId, clearDraft: true });
            } else {
              const create = createRowCommand(deps.doc(), { section: sec, line: num, points });
              deps.commit(create);
              if (Number.isInteger(graveVal) && graveVal >= 1) {
                deps.commit(
                  setAttributesCommand(
                    deps.doc(),
                    create.id,
                    { 'data-grave-count': String(graveVal) },
                    t('rowCount'),
                  ),
                );
              }
              deps.afterChange({ selection: create.id, clearDraft: true });
            }
          } catch (err) {
            msg.textContent = err.message;
          }
        },
      },
      [
        el('label', {}, [t('rowSection'), section]),
        el('label', {}, [t('rowLine'), line]),
        el('label', {}, [t('rowCountSplit'), rowsCount]),
        el('label', {}, [t('rowGravesPerRow'), gravesPerRow]),
        el('button', {
          type: 'submit',
          class: 'primary',
          text: pair ? t('rowSplitAdd') : t('rowAdd'),
        }),
        el('button', {
          type: 'button',
          text: t('cancel'),
          onclick: () => deps.afterChange({ clearDraft: true }),
        }),
        msg,
      ],
    );
  }

  function graveForm() {
    const point = deps.pendingGrave();
    const place = el('input', { type: 'number', min: '1', step: '1', 'aria-label': t('place') });
    const slot = el('select', { 'aria-label': t('slot') }, [
      el('option', { value: '', text: t('slotNone') }),
      el('option', { value: 'a', text: t('slotA') }),
      el('option', { value: 'b', text: t('slotB') }),
    ]);
    const msg = el('p', { class: 'error', role: 'alert' });
    return el(
      'form',
      {
        onsubmit: (e) => {
          e.preventDefault();
          const num = Number(place.value);
          if (!Number.isInteger(num) || num < 1) return (msg.textContent = t('graveNeedsPlace'));
          const row = rowAt(point);
          if (!row) return (msg.textContent = t('graveNoRow'));
          try {
            deps.commit(
              createGravePointCommand(deps.doc(), {
                section: row.section,
                line: row.line,
                place: num,
                slot: slot.value || null,
                x: point.x,
                y: point.y,
              }),
            );
            deps.afterChange({ clearDraft: true });
          } catch (err) {
            msg.textContent = err.message;
          }
        },
      },
      [
        el('label', {}, [t('place'), place]),
        el('label', {}, [t('slot'), slot]),
        el('button', { type: 'submit', class: 'primary', text: t('graveAdd') }),
        el('button', {
          type: 'button',
          text: t('cancel'),
          onclick: () => deps.afterChange({ clearDraft: true }),
        }),
        msg,
      ],
    );
  }

  /** The line element whose polygon contains a point, or null. */
  function rowAt(point) {
    const doc = deps.doc();
    for (const node of walkElements(doc.documentElement)) {
      if (node.getAttribute('data-kind') !== 'line' || node.nodeName !== 'polygon') continue;
      const pts = node
        .getAttribute('points')
        .trim()
        .split(/\s+/)
        .map((pair) => pair.split(',').map(Number))
        .map(([x, y]) => ({ x, y }));
      if (pointInPolygon(point, pts)) {
        return {
          section: node.getAttribute('data-section'),
          line: Number(node.getAttribute('data-line')),
        };
      }
    }
    return null;
  }

  function roadForm(isPathway = false) {
    const points = deps.draft();
    const msg = el('p', { class: 'error', role: 'alert' });
    const kind = isPathway ? 'pathway' : 'road';
    const proposal = deps.wandProposal?.();
    const hasName = el('label', {}, [
      el('input', { type: 'checkbox', onchange: (e) => updateNameField(e.target.checked) }),
      ' ' + (isPathway ? t('pathwayName') : t('roadName')),
    ]);
    const name = el('input', {
      type: 'text',
      maxlength: '100',
      hidden: '',
      'aria-label': isPathway ? t('pathwayName') : t('roadName'),
    });
    const leftWidth = el('input', {
      type: 'number',
      min: '0',
      step: '0.1',
      value: proposal?.road ? String(proposal.left) : '4',
      'aria-label': t('roadWidthLeft'),
    });
    const rightWidth = el('input', {
      type: 'number',
      min: '0',
      step: '0.1',
      value: proposal?.road ? String(proposal.right) : '4',
      'aria-label': t('roadWidthRight'),
    });
    const confidence = el('span', {
      class: 'road-confidence',
      text: proposal?.road
        ? t('roadConfidence', { n: Math.round(proposal.confidence * 100) })
        : '',
    });

    const updateNameField = (checked) => {
      name.hidden = !checked;
      if (!checked) name.value = '';
    };

    const snapBtn = el('button', {
      type: 'button',
      text: t('snapNearby'),
      disabled: canWrite ? undefined : '',
      onclick: (e) => {
        e.preventDefault();
        try {
          const doc = deps.doc();
          const cmd = snapNearbyCornersCommand(doc, { kind, threshold: 15 });
          if (cmd.changedCount > 0) {
            deps.commit(cmd);
            showBanner(t('snapDone', { n: cmd.changedCount }));
          } else {
            showBanner(t('snapNone'));
          }
        } catch (err) {
          msg.textContent = err.message;
        }
      },
    });

    return el(
      'form',
      {
        onsubmit: (e) => {
          e.preventDefault();
          if (!points || points.length < 2)
            return (msg.textContent = t(isPathway ? 'pathwayNeedsPoints' : 'roadNeedsPoints'));
          try {
            const id = getNextRoadId(deps.doc(), kind);
            const curveHandles = deps.curveHandles();
            const cmd = createRoadCommand(deps.doc(), {
              kind,
              points,
              id,
              name: hasName.querySelector('input[type="checkbox"]').checked
                ? name.value.trim()
                : null,
              curveHandles: curveHandles && curveHandles.length > 0 ? curveHandles : null,
              widthLeft: Number(leftWidth.value),
              widthRight: Number(rightWidth.value),
              confidence: proposal?.road ? proposal.confidence : 1,
              profile: proposal?.road ? proposal.profile : null,
            });
            deps.commit(cmd);
            deps.afterChange({ clearDraft: true });
          } catch (err) {
            msg.textContent = err.message;
          }
        },
      },
      [
        el('h3', { text: isPathway ? t('pathwayAdd') : t('roadAdd') }),
        hasName,
        name,
        el('label', {}, [t('roadWidthLeft'), leftWidth]),
        el('label', {}, [t('roadWidthRight'), rightWidth]),
        confidence,
        snapBtn,
        el('button', {
          type: 'submit',
          text: isPathway ? t('pathwayAdd') : t('roadAdd'),
          disabled: canWrite ? undefined : '',
        }),
        msg,
      ],
    );
  }

  /**
   * Feature form. For polygon and path kinds the points come from the draft;
   * for points they come from `pendingPoint`.
   */
  function featureForm(kind, feature) {
    const points = deps.draft();
    const point = deps.pendingPoint();
    const isPoint = FEATURE_TOOL_KINDS.find((k) => k.kind === kind)?.shape === 'point';
    const name = el('input', {
      type: 'text',
      maxlength: '200',
      value: feature?.name ?? '',
      'aria-label': t('featureName'),
    });
    const description = el(
      'textarea',
      { rows: '3', maxlength: '4000', 'aria-label': t('featureDescription') },
      [feature?.description ?? ''],
    );
    const url = el('input', {
      type: 'url',
      maxlength: '2000',
      value: feature?.url ?? '',
      'aria-label': t('featureUrl'),
    });
    const temporary = el('input', {
      type: 'checkbox',
      checked: feature?.temporary ? '' : undefined,
    });
    const validFrom = el('input', {
      type: 'date',
      value: feature?.valid_from ?? '',
      'aria-label': t('featureValidFrom'),
    });
    const validTo = el('input', {
      type: 'date',
      value: feature?.valid_to ?? '',
      'aria-label': t('featureValidTo'),
    });
    const color = el('input', {
      type: 'color',
      value: feature?.color ?? '#85C1E2',
      'aria-label': t('featureColor'),
      style: kind === 'note' ? '' : 'display: none;',
    });
    const msg = el('p', { class: 'error', role: 'alert' });
    const body = () => ({
      name: name.value.trim(),
      description: description.value.trim(),
      url: kind === 'building' && url.value.trim() ? url.value.trim() : null,
      temporary: temporary.checked,
      valid_from: validFrom.value || null,
      valid_to: validTo.value || null,
    });
    const form = el(
      'form',
      {
        onsubmit: async (e) => {
          e.preventDefault();
          const data = body();
          if (!data.name) return (msg.textContent = t('featureNeedsName'));
          try {
            if (feature) {
              await api(`${base}features/${feature.id}`, {
                method: 'PATCH',
                body: data,
                signal: undefined,
              });
              if (feature.name !== data.name) {
                deps.commit(setFeatureNameCommand(deps.doc(), feature.elementId, data.name));
              }
              if (kind === 'note' && feature.elementId) {
                deps.commit(setColorCommand(deps.doc(), feature.elementId, color.value));
              }
              await deps.refreshFeatures();
              showBanner(t('featureSaved'));
              return;
            }
            const created = await api(`${base}features`, {
              method: 'POST',
              body: { kind, ...data },
            });
            const element = createFeatureElementCommand(deps.doc(), {
              kind,
              featureId: created.feature.id,
              name: data.name,
              points: isPoint ? undefined : points,
              point: isPoint ? point : undefined,
            });
            deps.commit(element);
            if (kind === 'note') {
              deps.commit(setColorCommand(deps.doc(), element.id, color.value));
            }
            await deps.refreshFeatures();
            deps.afterChange({ selection: element.id, clearDraft: true });
          } catch (err) {
            msg.textContent = err instanceof ApiError ? err.message : t('featureUnsaved');
          }
        },
      },
      [
        el('label', {}, [t('featureName'), name]),
        el('label', {}, [t('featureDescription'), description]),
        ...(kind === 'building' ? [el('label', {}, [t('featureUrl'), url])] : []),
        ...(kind === 'note' ? [el('label', {}, [t('featureColor'), color])] : []),
        el('label', {}, [temporary, ' ' + t('featureTemporary')]),
        el('label', {}, [t('featureValidFrom'), validFrom]),
        el('label', {}, [t('featureValidTo'), validTo]),
        el('button', {
          type: 'submit',
          class: 'primary',
          text: feature ? t('featureSave') : t('featureAdd'),
        }),
        el('button', {
          type: 'button',
          text: t('cancel'),
          onclick: () => deps.afterChange({ clearDraft: true }),
        }),
        msg,
      ],
    );
    return form;
  }

  /**
   * Extract points array from a polygon element.
   * @param {Element} node - The polygon element
   * @returns {Array<{x: number, y: number}>} Array of points
   */
  function getPoints(node) {
    const pointsAttr = node.getAttribute('points');
    if (!pointsAttr) return [];
    const nums = pointsAttr
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter((n) => !isNaN(n));
    const points = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      points.push({ x: nums[i], y: nums[i + 1] });
    }
    return points;
  }

  /** Create a type conversion menu for an element. */
  function typeConversionMenu(node) {
    const elementId = node.getAttribute('id');
    const currentKind = node.getAttribute('data-kind');
    if (!elementId || !currentKind) return null;
    if (!canWrite) return null;

    const conversions = [];

    // Polygon types: building, area, section, row, note
    const polygonTypes = ['building', 'area', 'section', 'row', 'note'];
    if (polygonTypes.includes(currentKind)) {
      for (const target of polygonTypes) {
        if (target !== currentKind) {
          const labelKey = `convertTo${target.charAt(0).toUpperCase() + target.slice(1)}`;
          conversions.push(
            el('button', {
              type: 'button',
              text: t(labelKey),
              onclick: () => {
                deps.commit(convertToPolygonTypeCommand(deps.doc(), elementId, target));
                showBanner(t(labelKey));
              },
            }),
          );
        }
      }
    }

    // Feature polygon types: building, area, tree, statue, waterSource, trashCan, infoScreen
    const featureTypes = [
      'building',
      'area',
      'tree',
      'statue',
      'waterSource',
      'trashCan',
      'infoScreen',
    ];
    if (featureTypes.includes(currentKind)) {
      for (const target of featureTypes) {
        if (target !== currentKind) {
          const labelKey = `convertTo${target.charAt(0).toUpperCase() + target.slice(1)}`;
          conversions.push(
            el('button', {
              type: 'button',
              text: t(labelKey),
              onclick: () => {
                deps.commit(convertToPolygonTypeCommand(deps.doc(), elementId, target));
                showBanner(t(labelKey));
              },
            }),
          );
        }
      }
    }

    // Polyline types: road, pathway
    const polylineTypes = ['road', 'pathway'];
    if (polylineTypes.includes(currentKind)) {
      for (const target of polylineTypes) {
        if (target !== currentKind) {
          const labelKey = `convertTo${target.charAt(0).toUpperCase() + target.slice(1)}`;
          conversions.push(
            el('button', {
              type: 'button',
              text: t(labelKey),
              onclick: () => {
                deps.commit(convertToPolylineTypeCommand(deps.doc(), elementId, target));
                showBanner(t(labelKey));
              },
            }),
          );
        }
      }
    }

    if (conversions.length === 0) return null;

    return el('fieldset', { class: 'type-conversion' }, [
      el('legend', { text: t('convertType') }),
      ...conversions,
    ]);
  }

  /** Panel for a selected line row: section, line, side, count, flip, rotate, split, place range. */
  function rowPanel(node) {
    const id = node.getAttribute('id');
    if (!id) return [];

    const pts = getPoints(node);
    const edgeCount = pts.length;
    const currentEntryEdge = Number(node.getAttribute('data-entry-edge') ?? 0);
    const currentHeadstoneEdge = Number(node.getAttribute('data-headstone-edge') ?? edgeCount - 1);

    // Validate edge selection
    const conflict = validateEdgeSelection(node);

    const secInput = el('input', {
      type: 'text',
      maxlength: '40',
      value: node.getAttribute('data-section') ?? '',
      disabled: canWrite ? undefined : '',
      'aria-label': t('rowSection'),
      onchange: (e) => {
        const v = e.target.value.trim();
        if (v)
          deps.commit(setAttributesCommand(deps.doc(), id, { 'data-section': v }, t('rowSection')));
      },
    });
    const lineInput = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      value: node.getAttribute('data-line') ?? '',
      disabled: canWrite ? undefined : '',
      'aria-label': t('rowLine'),
      onchange: (e) => {
        const v = Math.floor(Number(e.target.value));
        if (Number.isInteger(v) && v >= 1) {
          deps.commit(
            setAttributesCommand(deps.doc(), id, { 'data-line': String(v) }, t('rowLine')),
          );
        }
      },
    });
    const count = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      value: node.getAttribute('data-grave-count') ?? '',
      disabled: canWrite ? undefined : '',
      'aria-label': t('rowCount'),
      onchange: (e) => {
        const v = e.target.value.trim();
        const changes =
          v === ''
            ? { 'data-grave-count': null }
            : { 'data-grave-count': String(Math.max(1, Math.floor(Number(v)))) };
        deps.commit(setAttributesCommand(deps.doc(), id, changes, t('rowCount')));
      },
    });

    // Entry edge selector
    const entryEdgeSelect = el(
      'select',
      {
        disabled: canWrite ? undefined : '',
        'aria-label': t('entryEdge'),
        onchange: (e) => {
          const edgeIdx = Number(e.target.value);
          deps.commit(setEntryEdgeCommand(deps.doc(), id, edgeIdx));
        },
      },
      Array.from({ length: edgeCount }, (_, i) =>
        el('option', {
          value: String(i),
          text: `${t('edge')} ${i}`,
          selected: i === currentEntryEdge ? '' : undefined,
        }),
      ),
    );

    // Headstone edge selector
    const headstoneEdgeSelect = el(
      'select',
      {
        disabled: canWrite ? undefined : '',
        'aria-label': t('headstoneEdge'),
        onchange: (e) => {
          const edgeIdx = Number(e.target.value);
          deps.commit(setHeadstoneEdgeCommand(deps.doc(), id, edgeIdx));
        },
      },
      Array.from({ length: edgeCount }, (_, i) =>
        el('option', {
          value: String(i),
          text: `${t('edge')} ${i}`,
          selected: i === currentHeadstoneEdge ? '' : undefined,
        }),
      ),
    );

    // Warning message (if conflict)
    const warningBox = conflict
      ? el('div', { class: 'edge-conflict-warning', role: 'alert' }, [conflict])
      : el('div', { hidden: '' });

    const children = [
      el('label', {}, [t('rowSection'), secInput]),
      el('label', {}, [t('rowLine'), lineInput]),
      el('label', {}, [t('rowCount'), count]),
      el('p', { class: 'hint', text: t('rowsCountHint') }),
      el('hr'),
      el('h4', { text: t('rowSideConfiguration') }),
      el('label', { style: 'display: flex; align-items: center; gap: 0.5em;' }, [
        el('span', {
          style:
            'display: inline-block; width: 1em; height: 1em; background: #28a745; border-radius: 2px;',
        }),
        t('entryEdge'),
        entryEdgeSelect,
      ]),
      el('label', { style: 'display: flex; align-items: center; gap: 0.5em;' }, [
        el('span', {
          style:
            'display: inline-block; width: 1em; height: 1em; background: #000000; border-radius: 2px;',
        }),
        t('headstoneEdge'),
        headstoneEdgeSelect,
      ]),
      warningBox,
      el('hr'),
      el('button', {
        type: 'button',
        text: t('rowFlip'),
        disabled: canWrite ? undefined : '',
        onclick: () => deps.commit(flipRowCommand(deps.doc(), id)),
      }),
      el('button', {
        type: 'button',
        text: t('rowRotateEdges'),
        disabled: canWrite ? undefined : '',
        onclick: () => deps.commit(rotateRowEdgesCommand(deps.doc(), id)),
      }),
    ];

    // Legacy: Show split button only if data-side is not 'single' (backward compat)
    if (node.getAttribute('data-side') !== 'single') {
      children.push(
        el('hr'),
        el('p', {
          class: 'hint',
          text: '⚠️ This row uses legacy split format (a/b sides). Consider converting to single-side with entry/headstone toggle.',
        }),
        el('button', {
          type: 'button',
          text: 'Convert from Split (Legacy)',
          disabled: canWrite ? undefined : '',
          onclick: () => {
            showBanner('Migration tool coming soon');
          },
        }),
      );
    } else if (node.getAttribute('data-side') === 'single') {
      children.push(
        el('button', {
          type: 'button',
          text: t('rowSplit'),
          disabled: canWrite ? undefined : '',
          onclick: () => {
            try {
              deps.commit(splitRowCommand(deps.doc(), id));
              deps.afterChange({ selection: null });
            } catch (err) {
              showBanner(err.message);
            }
          },
        }),
      );
    }
    const typeMenu = typeConversionMenu(node);
    if (typeMenu) children.push(typeMenu);
    return children;
  }

  /** Panel for a selected feature element: text fields, delete, and photos. */
  function featurePanel(node) {
    const featureId = node.getAttribute('data-feature');
    const feature = deps.features().find((f) => f.id === featureId);
    if (!feature) return [el('p', { text: t('featureUnsaved') })];
    const elementId = node.getAttribute('id');
    const form = featureForm(feature.kind, { ...feature, elementId });
    const photos = el(
      'ul',
      { class: 'photos' },
      feature.photos.map((photo, index) => photoItem(feature, photo, index, feature.photos)),
    );
    const upload = el('label', { class: 'button' }, [
      t('photoAdd'),
      el('input', {
        type: 'file',
        accept: 'image/png,image/jpeg,image/webp',
        hidden: '',
        disabled: canWrite ? undefined : '',
        onchange: (e) => addPhoto(feature, e.target.files?.[0], e.target),
      }),
    ]);
    const remove = el('button', {
      type: 'button',
      text: t('featureDelete'),
      disabled: canWrite ? undefined : '',
      onclick: async () => {
        try {
          await api(`${base}features/${feature.id}`, { method: 'DELETE' });
          deps.commit(removeElementCommand(deps.doc(), elementId));
          await deps.refreshFeatures();
          deps.afterChange({ selection: null });
        } catch (err) {
          showBanner(err.message);
        }
      },
    });
    const typeMenu = typeConversionMenu(node);
    const result = [form, el('h3', { text: t('photos') }), photos, upload, remove];
    if (typeMenu) result.push(typeMenu);
    return result;
  }

  /** Writes the PATCH calls of a reorder plan, then reloads the features. */
  async function movePhoto(feature, photos, index, direction) {
    const plan = reorderPlan(photos, index, direction);
    if (plan.length === 0) return;
    try {
      for (const write of plan) {
        await api(`${base}features/${feature.id}/photos/${write.id}`, {
          method: 'PATCH',
          body: { sort: write.sort },
        });
      }
      await deps.refreshFeatures();
    } catch (err) {
      showBanner(err.message);
    }
  }

  function photoItem(feature, photo, index, photos) {
    const availability = moveAvailability(index, photos.length);
    const caption = el('input', {
      type: 'text',
      maxlength: '500',
      value: photo.caption,
      'aria-label': t('photoCaption'),
    });
    return el('li', {}, [
      el('img', {
        src: assetUrl(photo.asset_id),
        alt: photo.caption || feature.name,
        width: '96',
        loading: 'lazy',
      }),
      caption,
      el('button', {
        type: 'button',
        text: t('photoMoveUp'),
        'aria-label': `${t('photoMoveUp')}: ${photo.caption || feature.name}`,
        disabled: canWrite && availability.up ? undefined : '',
        onclick: () => movePhoto(feature, photos, index, -1),
      }),
      el('button', {
        type: 'button',
        text: t('photoMoveDown'),
        'aria-label': `${t('photoMoveDown')}: ${photo.caption || feature.name}`,
        disabled: canWrite && availability.down ? undefined : '',
        onclick: () => movePhoto(feature, photos, index, 1),
      }),
      el('button', {
        type: 'button',
        text: t('photoSaveCaption'),
        onclick: async () => {
          try {
            await api(`${base}features/${feature.id}/photos/${photo.id}`, {
              method: 'PATCH',
              body: { caption: caption.value.trim() },
            });
            await deps.refreshFeatures();
          } catch (err) {
            showBanner(err.message);
          }
        },
      }),
      el('button', {
        type: 'button',
        text: t('photoRemove'),
        disabled: canWrite ? undefined : '',
        onclick: async () => {
          try {
            await api(`${base}features/${feature.id}/photos/${photo.id}`, { method: 'DELETE' });
            await deps.refreshFeatures();
          } catch (err) {
            showBanner(err.message);
          }
        },
      }),
    ]);
  }

  async function addPhoto(feature, file, input) {
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    form.append('kind', 'photo');
    try {
      const { asset } = await api(`${base}assets`, { method: 'POST', form });
      await api(`${base}features/${feature.id}/photos`, {
        method: 'POST',
        body: { asset_id: asset.id, caption: '' },
      });
      await deps.refreshFeatures();
    } catch (err) {
      showBanner(err.message);
    } finally {
      input.value = '';
    }
  }

  /** Whether a node is a line row, for the right panel. */
  const isRow = (node) => node.getAttribute('data-kind') === 'line';
  const isFeature = (node) => node.getAttribute('data-feature') !== null;

  /**
   * Get the next available road/pathway ID by scanning existing roads in the document.
   * @param {any} doc
   * @param {string} kind - 'road' or 'pathway'
   * @returns {number}
   */
  function getNextRoadId(doc, kind = 'road') {
    const layer = kind === 'pathway' ? 'pathways' : 'roads';
    let maxId = 0;
    for (const el of walkElements(doc.documentElement)) {
      if (el.getAttribute('data-layer') === layer && el.hasAttribute('data-id')) {
        const id = Number(el.getAttribute('data-id'));
        if (Number.isInteger(id) && id > maxId) maxId = id;
      }
    }
    return maxId + 1;
  }

  /**
   * Create a road/pathway element in the appropriate layer.
   * @param {any} doc
   * @param {{ kind: string, points: Point[], id: number, name: string | null, curveHandles?: Point[], widthLeft?: number, widthRight?: number, confidence?: number, profile?: any[] }} opts
   */
  function createRoadCommand(
    doc,
    { kind = 'road', points, id, name, curveHandles, widthLeft, widthRight, confidence, profile },
  ) {
    const isPathway = kind === 'pathway';
    const layerName = isPathway ? 'pathways' : 'roads';
    const prefix = isPathway ? 'p-' : 'r-';
    const id_str = `${prefix}${id}`;
    let node = null;

    return {
      label: isPathway ? t('pathwayAdd') : t('roadAdd'),
      do(target) {
        const layer = target.documentElement.querySelector(`[data-layer="${layerName}"]`);
        if (!layer) throw new Error(`${layerName} layer not found`);

        if (!node) {
          node = target.createElementNS(SVG_NAMESPACE, 'path');
          node.setAttribute('id', id_str);
          node.setAttribute('data-kind', kind);
          node.setAttribute('data-id', String(id));
          if (name) {
            node.setAttribute('data-name', name);
          }
          const left = Number.isFinite(widthLeft) && widthLeft >= 0 ? widthLeft : 4;
          const right = Number.isFinite(widthRight) && widthRight >= 0 ? widthRight : left;
          const confidenceValue =
            Number.isFinite(confidence) && confidence >= 0 && confidence <= 1 ? confidence : 1;
          node.setAttribute('data-road-width-left', String(left));
          node.setAttribute('data-road-width-right', String(right));
          node.setAttribute('data-road-confidence', String(confidenceValue));
          node.setAttribute(
            'data-road-profile',
            serializeRoadProfile(
              profile?.length
                ? profile
                : points.map((p) => ({
                    x: p.x,
                    y: p.y,
                    left,
                    right,
                    confidence: confidenceValue,
                    locked: false,
                  })),
            ),
          );

          let pathData;
          if (curveHandles && curveHandles.length > 0) {
            pathData = formatBezierPath(points, curveHandles);
            // Store control points for future editing
            node.setAttribute('data-curve-handles', JSON.stringify(curveHandles));
          } else {
            pathData = formatRoadPath(points);
          }
          node.setAttribute('d', pathData);
        }
        layer.appendChild(node);
      },
      undo() {
        node?.remove();
      },
    };
  }

  /**
   * Format an array of points into SVG path data (polyline style).
   * @param {Point[]} points
   * @returns {string}
   */
  function formatRoadPath(points) {
    if (points.length < 2) throw new Error('Road needs at least 2 points');
    return 'M' + points.map((p) => `${formatNumber(p.x)},${formatNumber(p.y)}`).join('L');
  }

  /**
   * Format a number to 2 decimal places (matching SVG schema).
   * @param {number} num
   * @returns {string}
   */
  function formatNumber(num) {
    return Math.round(num * 100) / 100;
  }

  return { draftForm, rowPanel, featurePanel, isRow, isFeature, mapPath };
}

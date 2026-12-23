/**
 * Side panels for the P7 tools: the line row, grave point and feature forms
 * shown while drawing, and the edit panels for selected rows and features.
 * Geometry goes through lineOps.js commands (undoable); feature rows go
 * through the features API.
 */

import { api, ApiError, mapPath } from '../api.js';
import { t } from '../../shared/i18n/index.js';
import { MAP_AREA_KINDS, SVG_NAMESPACE } from '../../../shared/svg/schema.js';
import {
  createFeatureElementCommand,
  createRowCommand,
  flipRowCommand,
  rotateRowEdgesCommand,
  setEntryEdgeCommand,
  setHeadstoneEdgeCommand,
  validateEdgeSelection,
  sectionAt,
  setFeatureNameCommand,
  splitRowIntoRowsCommand,
  allocateLineNumber,
} from '../core/lineOps.js';
import {
  newElementId,
  removeElementCommand,
  setAttributesCommand,
  snapNearbyCornersCommand,
} from '../core/editOps.js';
import { setColorCommand } from '../core/colorOps.js';
import { convertToPolygonTypeCommand, convertToPolylineTypeCommand } from '../core/typeOps.js';
import { serializeRoadProfile } from '../core/roadGeometry.js';
import { moveAvailability, reorderPlan } from './photoOrder.js';
import { walkElements } from '../../../shared/svg/xml.js';

import {
  browserStorage,
  collectRowPieces,
  findRangeOverlap,
  hasRange,
  rangeAttributes,
  rangeFromCount,
  rangeFromEnd,
  readRowMode,
  sortPieces,
  writeRowMode,
} from '../core/rowPieces.js';

export function findLayerByName(doc, layerName) {
  const root = doc?.documentElement;
  if (!root) return null;
  for (const element of [root, ...walkElements(root)]) {
    if (element.getAttribute?.('data-layer') === layerName) return element;
  }
  return null;
}

export function getNextRoadId(doc, kind = 'road') {
  const layerName = kind === 'pathway' ? 'pathways' : 'roads';
  const prefix = kind === 'pathway' ? 'p-' : 'r-';
  const roadLayer = findLayerByName(doc, layerName);
  let maxId = 0;
  if (!roadLayer) return 1;
  // Scan the whole document, not only this layer: an element elsewhere may
  // already own the id "r-N", and a second element with that id is rule 3.
  for (const el of walkElements(doc.documentElement)) {
    const id = Number(el.getAttribute('data-id'));
    if (Number.isInteger(id) && id > maxId) maxId = id;
    const ref = el.getAttribute('id') ?? '';
    if (ref.startsWith(prefix) && /^\d+$/.test(ref.slice(prefix.length))) {
      const n = Number(ref.slice(prefix.length));
      if (n > maxId) maxId = n;
    }
  }
  return maxId + 1;
}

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

/** Debounce repeated edits until the user pauses or leaves the field. */
/** Most graves that automatic detection or the grave count may set on one row. */
export const MAX_GRAVES_PER_ROW = 100;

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
    if (tool === 'line') return rowForm();
    if (tool === 'wand') {
      const prop = deps.wandProposal?.();
      return rowForm(prop?.graveCount ?? null);
    }
    if (tool === 'feature') return featureForm(deps.featureKind(), null);
    if (tool === 'roadwand') return roadForm(false);
    if (tool === 'road' || tool === 'pathway') return roadForm(tool === 'pathway');
    return null;
  }

  function rowForm(initialGraveCount = null) {
    const points = deps.draft();
    const guess = points?.length ? (sectionAt(deps.doc(), points[0]) ?? '') : '';
    const section = el('input', {
      type: 'text',
      value: guess,
      maxlength: '40',
      'aria-label': t('rowSection'),
    });
    const line = el('input', {
      type: 'text',
      maxlength: '40',
      value: '1',
      'aria-label': t('rowLine'),
    });
    const gravesPerRow = el('input', {
      type: 'number',
      min: '1',
      max: String(MAX_GRAVES_PER_ROW),
      step: '1',
      value: initialGraveCount ? String(initialGraveCount) : '',
      'aria-label': t('rowGravesPerRow'),
    });
    const partsInput = el('input', {
      type: 'number',
      min: '1',
      max: '50',
      step: '1',
      value: '1',
      'aria-label': t('rowPartsCreate'),
    });
    const msg = el('p', { class: 'error', role: 'alert' });
    const estimateHint = el('p', { class: 'hint', role: 'status' });

    /** Save the row. When a grave count is set, the grave lines are then found on the map. */
    function submit() {
      const sec = section.value.trim();
      const lineLabel = line.value.trim();
      const graveVal = gravesPerRow.value.trim() ? Math.floor(Number(gravesPerRow.value)) : null;
      if (!sec) return (msg.textContent = t('rowNeedsSection'));
      if (!lineLabel) return (msg.textContent = t('rowNeedsNumber'));
      if (graveVal > MAX_GRAVES_PER_ROW)
        return (msg.textContent = t('rowCountTooMany', { max: MAX_GRAVES_PER_ROW }));
      // Empty means 1: no split. Otherwise the same split as "Jaa hautarivi" after creation.
      const parts = partsInput.value.trim() === '' ? 1 : Math.floor(Number(partsInput.value));
      if (!(parts >= 1 && parts <= 50)) return (msg.textContent = t('rowPartsRange', { max: 50 }));
      try {
        const num = allocateLineNumber(deps.doc(), sec, lineLabel);
        const create = createRowCommand(deps.doc(), {
          section: sec,
          line: num,
          lineLabel,
          points,
        });
        // Same merge key: the row, its count and its split are one undo step.
        const mergeKey = `create-row-${create.id}`;
        deps.commit({ ...create, mergeKey });
        const counted = Number.isInteger(graveVal) && graveVal >= 1;
        if (counted) {
          deps.commit({
            ...setAttributesCommand(
              deps.doc(),
              create.id,
              { 'data-grave-count': String(graveVal) },
              t('rowCount'),
            ),
            mergeKey,
          });
        }
        let selectId = create.id;
        if (parts > 1) {
          const split = splitRowIntoRowsCommand(deps.doc(), create.id, parts);
          deps.commit({ ...split, mergeKey });
          selectId = split.firstId;
        }
        deps.setTool('select');
        deps.afterChange({ selection: selectId, clearDraft: true });
        // A split already gives each part its grave lines, so detection runs only without one.
        if (counted && parts === 1) {
          void deps.detectGraves?.(create.id, points, graveVal);
        }
      } catch (err) {
        msg.textContent = err.message;
      }
    }

    // With no count typed yet, estimate it from the drawn corners; the user can still change it.
    if (!initialGraveCount && points?.length && deps.estimateGraves) {
      void deps.estimateGraves(points).then((n) => {
        if (n && n <= MAX_GRAVES_PER_ROW && !gravesPerRow.value.trim()) {
          gravesPerRow.value = String(n);
          estimateHint.textContent = t('rowCountEstimated');
        }
      });
    }

    return el(
      'form',
      {
        onsubmit: (e) => {
          e.preventDefault();
          submit();
        },
      },
      [
        el('label', {}, [t('rowSection'), section]),
        el('label', {}, [t('rowLine'), line]),
        el('label', {}, [t('rowGravesPerRow'), gravesPerRow]),
        estimateHint,
        el('label', {}, [t('rowPartsCreate'), partsInput]),
        el('p', { class: 'hint', text: t('rowPartsHint') }),
        el('button', {
          type: 'submit',
          class: 'primary',
          text: t('rowAdd'),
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
      text: proposal?.road ? t('roadConfidence', { n: Math.round(proposal.confidence * 100) }) : '',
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
          if (!deps.canEditRoad?.(kind)) return (msg.textContent = t('layerLocked'));
          if (!points || points.length < 2)
            return (msg.textContent = t(isPathway ? 'pathwayNeedsPoints' : 'roadNeedsPoints'));
          try {
            const id = getNextRoadId(deps.doc(), kind);
            const cmd = createRoadCommand(deps.doc(), {
              kind,
              points,
              id,
              name: hasName.querySelector('input[type="checkbox"]').checked
                ? name.value.trim()
                : null,
              widthLeft: Number(leftWidth.value),
              widthRight: Number(rightWidth.value),
              confidence: proposal?.road ? proposal.confidence : 1,
              profile: proposal?.road ? proposal.profile : null,
            });
            deps.commit(cmd);
            deps.setTool('select');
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
    const areaKind = el(
      'select',
      { 'aria-label': t('mapAreaKind') },
      MAP_AREA_KINDS.map((value) =>
        el('option', {
          value,
          text: t(`areaKind.${value}`),
          selected: (feature?.areaKind ?? 'parkingLot') === value ? '' : undefined,
        }),
      ),
    );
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
              if (kind === 'area' && feature.elementId) {
                deps.commit(
                  setAttributesCommand(
                    deps.doc(),
                    feature.elementId,
                    { 'data-area-kind': areaKind.value },
                    t('mapAreaKind'),
                  ),
                );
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
            if (kind === 'area') {
              deps.commit(
                setAttributesCommand(
                  deps.doc(),
                  element.id,
                  { 'data-area-kind': areaKind.value },
                  t('mapAreaKind'),
                ),
              );
            }
            await deps.refreshFeatures();
            deps.setTool('select');
            deps.afterChange({ selection: element.id, clearDraft: true });
          } catch (err) {
            msg.textContent = err instanceof ApiError ? err.message : t('featureUnsaved');
          }
        },
      },
      [
        el('label', {}, [t('featureName'), name]),
        el('label', {}, [t('featureDescription'), description]),
        ...(kind === 'area' ? [el('label', {}, [t('mapAreaKind'), areaKind])] : []),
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
          if (node.hasAttribute('data-shape-points') && target === 'row') continue;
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

  /**
   * Advanced mode: one editable place range per polygon piece of the selected
   * row (same section and line). Start + end and start + count stay in sync.
   */
  function piecesSection(node) {
    const selectedId = node.getAttribute('id');
    const section = node.getAttribute('data-section') ?? '';
    const line = node.getAttribute('data-line') ?? '';
    const loadPieces = () => collectRowPieces(deps.doc(), section, line);
    const pieces = sortPieces(loadPieces());
    return el('fieldset', { class: 'row-pieces' }, [
      el('legend', { text: t('rowPiecesTitle') }),
      el('p', { class: 'hint', text: t('rowPiecesHint') }),
      ...pieces.map((piece, index) => pieceItem(piece, index + 1, selectedId, loadPieces)),
    ]);
  }

  /** One piece's place range fields, with inline errors. */
  function pieceItem(piece, number, selectedId, loadPieces) {
    const count = piece.from != null && piece.to != null ? piece.to - piece.from + 1 : piece.count;
    const field = (label, value) =>
      el('input', {
        type: 'number',
        min: '1',
        step: '1',
        value: value ?? '',
        disabled: canWrite ? undefined : '',
        'aria-label': t(label),
      });
    const from = field('rowPlaceFrom', piece.from);
    const end = field('rowPlaceTo', piece.to);
    const countInput = field('rowPieceCount', count);
    const msg = el('p', { class: 'error', role: 'alert' });
    const initialOverlap = hasRange(piece) ? findRangeOverlap(loadPieces(), piece.id, piece) : null;
    if (initialOverlap) {
      const others = sortPieces(loadPieces());
      msg.textContent = t('rowPieceErrorOverlap', {
        n: others.findIndex((p) => p.id === initialOverlap.id) + 1,
      });
    }

    // Keep the other field in step with the one being typed in.
    // 'end' derives the count; 'from' and 'count' derive the end.
    const sync = (changed) => {
      const result =
        changed === 'end'
          ? rangeFromEnd(from.value, end.value)
          : rangeFromCount(from.value, countInput.value);
      if (result.error) {
        msg.textContent = t(result.error);
        return;
      }
      msg.textContent = '';
      if (changed === 'end') countInput.value = String(result.count);
      else end.value = String(result.to);
    };

    const commit = (changed) => {
      const result =
        changed === 'end'
          ? rangeFromEnd(from.value, end.value)
          : rangeFromCount(from.value, countInput.value);
      if (result.error) {
        msg.textContent = t(result.error);
        return;
      }
      const all = sortPieces(loadPieces());
      const overlap = findRangeOverlap(all, piece.id, result);
      if (overlap) {
        msg.textContent = t('rowPieceErrorOverlap', {
          n: all.findIndex((p) => p.id === overlap.id) + 1,
        });
        return;
      }
      msg.textContent = '';
      const unchanged =
        piece.from === result.from && piece.to === result.to && piece.count === result.count;
      if (unchanged) return;
      try {
        deps.commit(
          setAttributesCommand(deps.doc(), piece.id, rangeAttributes(result), t('rowPiecesTitle')),
        );
        deps.afterChange({ selection: selectedId });
      } catch (err) {
        msg.textContent = err.message;
      }
    };

    from.addEventListener('input', () => sync('from'));
    countInput.addEventListener('input', () => sync('count'));
    end.addEventListener('input', () => sync('end'));
    from.addEventListener('change', () => commit('from'));
    countInput.addEventListener('change', () => commit('count'));
    end.addEventListener('change', () => commit('end'));

    return el('div', { class: 'row-piece' + (piece.id === selectedId ? ' current' : '') }, [
      el('h5', { text: t('rowPieceLabel', { n: number }) }),
      el('label', {}, [t('rowPlaceFrom'), from]),
      el('label', {}, [t('rowPlaceTo'), end]),
      el('label', {}, [t('rowPieceCount'), countInput]),
      ...(hasRange(piece) ? [] : [el('p', { class: 'hint', text: t('rowPieceNoRange') })]),
      msg,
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
    });
    // Text and number fields save once, when left (blur) or on Enter, never while typing:
    // a save re-renders this panel and would drop the focus from the field.
    const secCommit = () => {
      const v = secInput.value.trim();
      if (v && v !== (node.getAttribute('data-section') ?? ''))
        deps.commit(setAttributesCommand(deps.doc(), id, { 'data-section': v }, t('rowSection')));
    };
    secInput.addEventListener('blur', secCommit);
    const lineInput = el('input', {
      type: 'text',
      maxlength: '40',
      value: node.getAttribute('data-line-label') ?? node.getAttribute('data-line') ?? '',
      disabled: canWrite ? undefined : '',
      'aria-label': t('rowLine'),
    });
    const lineCommit = () => {
      const v = lineInput.value.trim();
      if (
        v &&
        v !== (node.getAttribute('data-line-label') ?? node.getAttribute('data-line') ?? '')
      ) {
        const changes =
          /^[1-9]\d*$/.test(v) && Number(v) !== Number(node.getAttribute('data-line'))
            ? { 'data-line': v, 'data-line-label': v }
            : { 'data-line-label': v };
        deps.commit(setAttributesCommand(deps.doc(), id, changes, t('rowLine')));
      }
    };
    lineInput.addEventListener('blur', lineCommit);
    const count = el('input', {
      type: 'number',
      min: '1',
      max: String(MAX_GRAVES_PER_ROW),
      step: '1',
      value: node.getAttribute('data-grave-count') ?? '',
      disabled: canWrite ? undefined : '',
      'aria-label': t('rowCount'),
    });
    const countMsg = el('p', { class: 'error', role: 'alert' });
    // Saves when the field is left or Enter is pressed (see the note on secCommit).
    const commitCount = () => {
      const v = count.value.trim();
      if (v !== '' && Math.floor(Number(v)) > MAX_GRAVES_PER_ROW) {
        countMsg.textContent = t('rowCountTooMany', { max: MAX_GRAVES_PER_ROW });
        return;
      }
      countMsg.textContent = '';
      const next = v === '' ? null : String(Math.max(1, Math.floor(Number(v))));
      if (next === node.getAttribute('data-grave-count')) return;
      const changes = { 'data-grave-count': next };
      deps.commit(setAttributesCommand(deps.doc(), id, changes, t('rowCount')));
    };
    count.addEventListener('change', commitCount);
    count.addEventListener('blur', commitCount);
    count.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      commitCount();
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

    const mode = readRowMode(browserStorage());
    const modeSwitch = el('fieldset', { class: 'row-mode-switch' }, [
      el('legend', { text: t('rowModeTitle') }),
      ...['simple', 'advanced'].map((value) =>
        el('button', {
          type: 'button',
          class: mode === value ? 'primary' : undefined,
          'aria-pressed': String(mode === value),
          text: t(value === 'simple' ? 'rowModeSimple' : 'rowModeAdvanced'),
          onclick: () => {
            writeRowMode(browserStorage(), value);
            deps.afterChange({ selection: id });
          },
        }),
      ),
    ]);

    const children = [
      modeSwitch,
      el('label', {}, [t('rowSection'), secInput]),
      el('label', {}, [t('rowLine'), lineInput]),
      ...(mode === 'simple'
        ? [
            el('label', {}, [t('rowCount'), count]),
            countMsg,
            el('p', { class: 'hint', text: t('rowsCountHint') }),
            el('button', {
              type: 'button',
              text: t('rowDetectButton'),
              disabled: canWrite && deps.hasBackground?.() ? undefined : '',
              onclick: async () => {
                // Empty count: estimate it from the corners, fill it in, then detect.
                const pts = getPoints(node);
                let n = Math.floor(Number(count.value));
                if (n > MAX_GRAVES_PER_ROW) {
                  countMsg.textContent = t('rowCountTooMany', { max: MAX_GRAVES_PER_ROW });
                  return;
                }
                if (!(n >= 1)) {
                  n = (await deps.estimateGraves?.(pts, node)) ?? 0;
                  if (n > MAX_GRAVES_PER_ROW) {
                    countMsg.textContent = t('rowCountTooMany', { max: MAX_GRAVES_PER_ROW });
                    return;
                  }
                  if (n >= 1) {
                    deps.commit(
                      setAttributesCommand(
                        deps.doc(),
                        id,
                        { 'data-grave-count': String(n) },
                        t('rowCount'),
                      ),
                    );
                    // Re-render the panel so the field shows the committed count.
                    deps.afterChange({ selection: id });
                  }
                }
                if (n >= 1) void deps.detectGraves?.(id, pts, n);
              },
            }),
          ]
        : []),
    ];
    // Side configuration goes below the split controls, so it is pushed after them.
    const sideConfig = [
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

    const splitCount = el('input', {
      type: 'number',
      min: '2',
      max: '50',
      step: '1',
      value: '2',
      disabled: canWrite ? undefined : '',
      'aria-label': t('rowCountSplit'),
    });
    const splitMessage = el('p', { class: 'error', role: 'alert' });
    children.push(
      el('fieldset', { class: 'row-split-controls' }, [
        el('legend', { text: t('rowSplitTitle') }),
        el('label', {}, [t('rowCountSplit'), splitCount]),
        el('button', {
          type: 'button',
          text: t('rowSplitAction'),
          disabled: canWrite ? undefined : '',
          onclick: () => {
            try {
              const rowCount = Math.floor(Number(splitCount.value));
              const command = splitRowIntoRowsCommand(deps.doc(), id, rowCount);
              deps.commit(command);
              deps.afterChange({ selection: command.firstId });
            } catch (err) {
              splitMessage.textContent = err.message;
            }
          },
        }),
        splitMessage,
      ]),
    );

    children.push(el('hr'), ...sideConfig);
    if (mode === 'advanced') children.push(piecesSection(node));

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
    const form = featureForm(feature.kind, {
      ...feature,
      elementId,
      areaKind: node.getAttribute('data-area-kind') ?? undefined,
    });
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
  const isRow = (node) => ['line', 'row'].includes(node.getAttribute('data-kind'));
  const isFeature = (node) => node.getAttribute('data-feature') !== null;

  /**
   * Get the next available road/pathway ID by scanning existing roads in the document.
   * @param {any} doc
   * @param {string} kind - 'road' or 'pathway'
   * @returns {number}
   */
  /**
   * Create a road/pathway element in the appropriate layer.
   * @param {any} doc
   * @param {{ kind: string, points: Point[], id: number, name: string | null, widthLeft?: number, widthRight?: number, confidence?: number, profile?: any[] }} opts
   */
  function createRoadCommand(
    doc,
    { kind = 'road', points, id, name, widthLeft, widthRight, confidence, profile },
  ) {
    const isPathway = kind === 'pathway';
    const layerName = isPathway ? 'pathways' : 'roads';
    const prefix = isPathway ? 'p-' : 'r-';
    // The id is picked once, when the command is made, so redo gives the same id.
    const id_str = newElementId(doc, `${prefix}${id}`);
    let node = null;

    return {
      label: isPathway ? t('pathwayAdd') : t('roadAdd'),
      do(target) {
        const layer = findLayerByName(target, layerName);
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

          node.setAttribute('d', formatRoadPath(points));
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

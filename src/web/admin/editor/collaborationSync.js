import { diff, parse, serialize } from '../../../shared/svg/index.js';
import { ensureLayer } from '../../../shared/svg/layers.js';
import { walkElements } from '../../../shared/svg/xml.js';
import { normalizeAttribute } from '../../../shared/svg/parse.js';

function findById(doc, id) {
  for (const element of [doc.documentElement, ...walkElements(doc.documentElement)]) {
    if (element.getAttribute?.('id') === id) return element;
  }
  return null;
}

function elementId(element) {
  return element?.getAttribute?.('id') ?? null;
}

function parentKey(element) {
  const parent = element?.parentNode;
  if (!parent) return null;
  return (
    elementId(parent) ??
    parent.getAttribute?.('data-layer') ??
    parent.tagName ??
    parent.nodeName ??
    null
  );
}

function descendantIds(doc, parentId) {
  const parent = findById(doc, parentId);
  if (!parent) return new Set();
  const ids = new Set([parentId]);
  for (const descendant of walkElements(parent)) {
    const id = elementId(descendant);
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * @param {Document} acknowledged
 * @param {Document} remote
 * @returns {Set<string>}
 */
export function remoteChangeIds(acknowledged, remote) {
  const changes = diff(acknowledged, remote);
  return new Set([
    ...changes.added.map((change) => change.id),
    ...changes.removed.map((change) => change.id),
    ...changes.changed.map((change) => change.id),
  ]);
}

/**
 * Ids of the elements another editor added in `remoteSvg` since `acknowledgedSvg`, without this
 * editor's own new elements (its save answer may have been lost, so the server already has them).
 */
export function otherAddedIds(acknowledgedSvg, remoteSvg, ownNewIds) {
  const own = new Set(ownNewIds);
  return diff(parse(acknowledgedSvg), parse(remoteSvg))
    .added.map((change) => change.id)
    .filter((id) => !own.has(id));
}

/** Attributes whose changes may merge with another change on the same element. */
const MERGEABLE_ATTRIBUTES = new Set(['data-line', 'data-line-label', 'data-section']);

/**
 * Two changes to one element clash when both changed the same attribute, when one side added or
 * removed the element, or when both sides changed an attribute outside MERGEABLE_ATTRIBUTES.
 */
function attributesClash(id, localChanges, remoteChanges) {
  const local = localChanges.changed.find((change) => change.id === id);
  const remote = remoteChanges.changed.find((change) => change.id === id);
  if (!local || !remote) return true;
  const localNames = Object.keys(local.attrs ?? {});
  const remoteNames = Object.keys(remote.attrs ?? {});
  if (localNames.some((name) => remoteNames.includes(name))) return true;
  // Numbering may merge with any other change on the element. Two changes to anything else clash.
  const localOther = localNames.some((name) => !MERGEABLE_ATTRIBUTES.has(name));
  const remoteOther = remoteNames.some((name) => !MERGEABLE_ATTRIBUTES.has(name));
  return localOther && remoteOther;
}

/** A canonical text of an element and its subtree, so equal elements compare equal. */
function signature(element) {
  const attributes = Array.from(
    { length: element.attributes?.length ?? 0 },
    (_, index) => element.attributes[index],
  )
    .map((attribute) => `${attribute.name}=${normalizeAttribute(attribute.name, attribute.value)}`)
    .sort()
    .join(' ');
  const children = Array.from(element.childNodes ?? [], (node) => {
    if (node.nodeType === 1) return signature(node);
    if (node.nodeType === 3) return `#${node.nodeValue}`;
    return '';
  }).join('');
  return `<${element.tagName} ${attributes}>${children}</${element.tagName}>`;
}

function sameElement(a, b) {
  return Boolean(a && b) && signature(a) === signature(b);
}

/**
 * @param {Document} acknowledged
 * @param {Document} local
 * @param {Document} remote
 * @returns {{ conflicts: Set<string>, remoteIds: Set<string> }}
 */
export function findSyncConflicts(acknowledged, local, remote) {
  const localChanges = diff(acknowledged, local);
  const remoteChanges = diff(acknowledged, remote);
  const localIds = new Set([
    ...localChanges.added.map((change) => change.id),
    ...localChanges.removed.map((change) => change.id),
    ...localChanges.changed.map((change) => change.id),
  ]);
  const remoteIds = remoteChangeIds(acknowledged, remote);
  const acknowledgedElements = [...walkElements(acknowledged.documentElement)];
  const localElements = [...walkElements(local.documentElement)];
  const remoteElements = [...walkElements(remote.documentElement)];
  const localById = new Map(localElements.map((element) => [elementId(element), element]));
  const remoteById = new Map(remoteElements.map((element) => [elementId(element), element]));
  const acknowledgedById = new Map(
    acknowledgedElements.map((element) => [elementId(element), element]),
  );

  const structuralLocalIds = new Set();
  const structuralRemoteIds = new Set();
  for (const [id, acknowledgedElement] of acknowledgedById) {
    if (!id) continue;
    const localElement = localById.get(id);
    const remoteElement = remoteById.get(id);
    if (localElement && remoteElement) {
      const leaf = ![acknowledgedElement, localElement, remoteElement].some(hasChildElements);
      if (
        parentKey(localElement) !== parentKey(acknowledgedElement) ||
        parentKey(remoteElement) !== parentKey(acknowledgedElement)
      ) {
        if (parentKey(localElement) !== parentKey(acknowledgedElement)) {
          structuralLocalIds.add(id);
        }
        if (parentKey(remoteElement) !== parentKey(acknowledgedElement)) {
          structuralRemoteIds.add(id);
        }
      }
      if (leaf && localElement.textContent !== acknowledgedElement.textContent) {
        structuralLocalIds.add(id);
      }
      if (leaf && remoteElement.textContent !== acknowledgedElement.textContent) {
        structuralRemoteIds.add(id);
      }
      if (
        localElement.tagName !== acknowledgedElement.tagName ||
        remoteElement.tagName !== acknowledgedElement.tagName
      ) {
        if (localElement.tagName !== acknowledgedElement.tagName) structuralLocalIds.add(id);
        if (remoteElement.tagName !== acknowledgedElement.tagName) structuralRemoteIds.add(id);
      }
    }
  }

  const conflicts = new Set([
    ...[...remoteIds].filter(
      (id) => localIds.has(id) && attributesClash(id, localChanges, remoteChanges),
    ),
    ...[...structuralRemoteIds].filter((id) => structuralLocalIds.has(id)),
  ]);
  for (const change of remoteChanges.removed) {
    const remoteRemovedSubtree = descendantIds(acknowledged, change.id);
    if ([...remoteRemovedSubtree].some((id) => localIds.has(id))) {
      conflicts.add(change.id);
    }
  }
  for (const change of localChanges.removed) {
    const localRemovedSubtree = descendantIds(acknowledged, change.id);
    if ([...localRemovedSubtree].some((id) => remoteIds.has(id))) {
      conflicts.add(change.id);
    }
  }
  for (const id of structuralRemoteIds) {
    const remoteElement = remoteById.get(id);
    const acknowledgedElement = acknowledgedById.get(id);
    if (
      remoteElement &&
      acknowledgedElement &&
      remoteElement.tagName !== acknowledgedElement.tagName
    ) {
      conflicts.add(id);
    }
  }
  // Both editors made the same change (or both removed the element): not a conflict.
  for (const id of [...conflicts]) {
    const localElement = localById.get(id);
    const remoteElement = remoteById.get(id);
    if ((!localElement && !remoteElement) || sameElement(localElement, remoteElement)) {
      conflicts.delete(id);
    }
  }
  return { conflicts, remoteIds };
}

/** The document's xmldom has no append, remove or querySelector: these helpers use the DOM calls it does have. */
function removeElement(element) {
  element?.parentNode?.removeChild(element);
}

function hasChildElements(element) {
  for (const child of element.childNodes ?? []) if (child.nodeType === 1) return true;
  return false;
}

function localParentForRemoteParent(local, remoteParent) {
  if (!remoteParent) return local.documentElement;
  const id = remoteParent.getAttribute?.('id');
  if (id) return findById(local, id) ?? local.documentElement;
  const dataLayer = remoteParent.getAttribute?.('data-layer');
  if (dataLayer) {
    for (const element of [local.documentElement, ...walkElements(local.documentElement)]) {
      if (element.getAttribute?.('data-layer') === dataLayer) return element;
    }
    // This document has no such layer yet (another editor added its first element): create it.
    return ensureLayer(local, dataLayer);
  }
  for (const element of walkElements(local.documentElement)) {
    if (element.tagName === remoteParent.tagName) return element;
  }
  return local.documentElement;
}

/**
 * Applies what others changed (acknowledged -> remote) to a live document, in
 * place, so undo steps that hold its nodes stay valid. Nothing changes when the
 * two sets of edits conflict.
 * @param {Document} local the live document, changed in place
 * @param {{ acknowledgedSvg: string, remoteSvg: string }} input
 * @returns {{ conflicts: string[], remoteIds: string[] }}
 */
export function mergeOthersIntoDocument(local, input) {
  const acknowledged = parse(input.acknowledgedSvg);
  const remote = parse(input.remoteSvg);
  const acknowledgedChanges = diff(acknowledged, remote);
  const { conflicts, remoteIds } = findSyncConflicts(acknowledged, local, remote);
  if (conflicts.size > 0) return { conflicts: [...conflicts].sort(), remoteIds: [] };

  for (const change of acknowledgedChanges.removed) {
    removeElement(findById(local, change.id));
  }

  for (const change of acknowledgedChanges.changed) {
    const element = findById(local, change.id);
    if (!element) continue;
    if (change.attrs.tag) continue;
    for (const [name, value] of Object.entries(change.attrs)) {
      if (name === 'tag') continue;
      if (value.to === null) element.removeAttribute(name);
      else element.setAttribute(name, value.to);
    }
  }

  for (const acknowledgedElement of walkElements(acknowledged.documentElement)) {
    const id = elementId(acknowledgedElement);
    if (!id) continue;
    const localElement = findById(local, id);
    const remoteElement = findById(remote, id);
    if (!localElement || !remoteElement) continue;

    // Text is only copied for leaf elements: setting textContent on an element with
    // children would replace the children.
    if (
      remoteElement.textContent !== acknowledgedElement.textContent &&
      !hasChildElements(remoteElement) &&
      !hasChildElements(acknowledgedElement) &&
      !hasChildElements(localElement)
    ) {
      localElement.textContent = remoteElement.textContent;
    }

    if (parentKey(remoteElement) !== parentKey(acknowledgedElement)) {
      const remoteParent = remoteElement.parentNode;
      if (remoteParent) {
        const parent = localParentForRemoteParent(local, remoteParent);
        if (parent && localElement.parentNode !== parent) {
          removeElement(localElement);
          parent.appendChild(localElement);
        }
      }
    }
  }

  for (const change of acknowledgedChanges.added) {
    if (findById(local, change.id)) continue;
    const remoteElement = findById(remote, change.id);
    if (!remoteElement) continue;
    const parent = localParentForRemoteParent(local, remoteElement.parentElement);
    parent.appendChild(local.importNode(remoteElement, true));
  }

  return { conflicts: [], remoteIds: [...remoteIds].sort() };
}

/**
 * Text form of `mergeOthersIntoDocument`: applies remote changes to a local map and
 * returns the merged text, or the local text unchanged on a conflict.
 * @param {{ acknowledgedSvg: string, localSvg: string, remoteSvg: string }} input
 * @returns {{ svg: string, conflicts: string[], remoteIds: string[] }}
 */
export function mergeRemoteMap(input) {
  const local = parse(input.localSvg);
  const result = mergeOthersIntoDocument(local, input);
  if (result.conflicts.length > 0) {
    return { svg: input.localSvg, conflicts: result.conflicts, remoteIds: [] };
  }
  return { svg: serialize(local), conflicts: [], remoteIds: result.remoteIds };
}

/**
 * What the editor does with a map the server returned while it was checking for
 * changes by others:
 * - `ignore`: the answer is older than this editor's version or older than the
 *   version it asked for, so it is dropped.
 * - `wait-save`: a save is in flight; the sync runs after it.
 * - `wait-gesture`: a drag or drawing is in progress; the periodic check asks again.
 * - `apply`: merge or replace the document with the answer.
 *
 * @param {{ serverLock: number, localLock: number, expectedLock: number | null, saveInFlight: boolean, gestureActive: boolean }} input
 * @returns {'ignore' | 'wait-save' | 'wait-gesture' | 'apply'}
 */
export function serverMapDecision({
  serverLock,
  localLock,
  expectedLock,
  saveInFlight,
  gestureActive,
}) {
  if (expectedLock !== null && serverLock < expectedLock) return 'ignore';
  if (serverLock <= localLock) return 'ignore';
  if (saveInFlight) return 'wait-save';
  if (gestureActive) return 'wait-gesture';
  return 'apply';
}

/**
 * Copies the given elements from `source` into an SVG text: an element that exists in both
 * is replaced, one that exists only in `source` is added to its layer, and one that is gone
 * from `source` is removed.
 */
function withElementsFrom(svg, source, ids) {
  const doc = parse(svg);
  for (const id of ids) {
    const target = findById(doc, id);
    const mine = findById(source, id);
    if (!target && !mine) continue;
    if (target && mine) {
      target.parentNode.replaceChild(doc.importNode(mine, true), target);
    } else if (target) {
      target.parentNode.removeChild(target);
    } else {
      const parent = localParentForRemoteParent(doc, mine.parentNode);
      parent.appendChild(doc.importNode(mine, true));
    }
  }
  return serialize(doc);
}

/**
 * "Keep mine" after a conflict: the local version of each conflicting element is kept, and
 * everything else is merged in the usual way, so the other editor's rows stay. The result
 * is checked again; when conflicts remain nothing is merged and they are returned.
 * @param {{ baseSvg: string, localSvg: string, serverSvg: string }} input
 * @returns {{ svg: string, conflicts: string[] }}
 */
export function keepMineMerge({ baseSvg, localSvg, serverSvg }) {
  const { conflicts } = findSyncConflicts(parse(baseSvg), parse(localSvg), parse(serverSvg));
  if (conflicts.size === 0) {
    const doc = parse(localSvg);
    const result = mergeOthersIntoDocument(doc, { acknowledgedSvg: baseSvg, remoteSvg: serverSvg });
    return { svg: serialize(doc), conflicts: result.conflicts };
  }
  const ids = [...conflicts];
  // With the conflicting elements taken from this editor on both sides of the merge, they
  // carry no change for the merge to apply, and the other changes merge as usual.
  const acknowledgedSvg = withElementsFrom(baseSvg, parse(localSvg), ids);
  const remoteSvg = withElementsFrom(serverSvg, parse(localSvg), ids);
  const doc = parse(localSvg);
  const result = mergeOthersIntoDocument(doc, { acknowledgedSvg, remoteSvg });
  if (result.conflicts.length > 0) return { svg: localSvg, conflicts: result.conflicts };
  return { svg: serialize(doc), conflicts: [] };
}

/** The points of a polygon element, as {x, y} pairs. */
function polygonPoints(element) {
  return (element.getAttribute('points') ?? '')
    .trim()
    .split(/\s+/)
    .map((pair) => pair.split(',').map(Number))
    .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
    .map(([x, y]) => ({ x, y }));
}

/** Even-odd rule: is the point inside the polygon. */
function insidePolygon(point, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * After others' changes are merged, a row this editor added can clash with a row another editor
 * added with the same number. The clash is solved by moving this editor's new rows of that section
 * to the next free numbers, all by the same step, so their order stays. Their labels that were
 * the number, their new grave points inside them, and new roads and pathways that clash get new
 * numbers too. Nothing else is changed. Ids are not changed.
 *
 * @param {any} doc the live document, changed in place
 * @param {{ ownNewIds: string[], otherNewIds: string[] }} input
 * @returns {{ changed: string[], rowMoves: { section: string, from: string, to: string }[] }}
 */
export function moveOwnNewNumbers(doc, { ownNewIds, otherNewIds }) {
  const own = new Set(ownNewIds);
  const others = new Set(otherNewIds);
  const elements = [...walkElements(doc.documentElement)];
  const changed = new Set();
  const rowMoves = [];

  const rows = elements.filter(
    (el) =>
      (el.getAttribute('data-kind') === 'line' || el.getAttribute('data-kind') === 'row') &&
      el.getAttribute('data-line') !== null,
  );
  const bySection = new Map();
  for (const row of rows) {
    const section = row.getAttribute('data-section') ?? '';
    if (!bySection.has(section)) bySection.set(section, []);
    bySection.get(section).push(row);
  }

  const movedNumbers = new Map(); // section -> Map(old line -> new line)
  for (const [section, sectionRows] of bySection) {
    const ownRows = sectionRows.filter((row) => own.has(row.getAttribute('id')));
    if (ownRows.length === 0) continue;
    const clash = ownRows.some((row) =>
      sectionRows.some(
        (other) =>
          others.has(other.getAttribute('id')) &&
          other.getAttribute('data-line') === row.getAttribute('data-line'),
      ),
    );
    if (!clash) continue;
    if (!ownRows.every((row) => Number.isInteger(Number(row.getAttribute('data-line'))))) continue;

    // The smallest step at which no number of these rows is used by another row of the section.
    const taken = new Set(
      sectionRows
        .filter((row) => !own.has(row.getAttribute('id')))
        .map((row) => row.getAttribute('data-line')),
    );
    const ownNumbers = ownRows.map((row) => Number(row.getAttribute('data-line')));
    let step = 1;
    while (ownNumbers.some((number) => taken.has(String(number + step)))) step += 1;

    const remap = new Map();
    for (const row of ownRows) {
      const oldLine = row.getAttribute('data-line');
      const newLine = String(Number(oldLine) + step);
      remap.set(oldLine, newLine);
      // A label that is only the number moves with it. Other labels (such as "5b") stay.
      if (row.getAttribute('data-line-label') === oldLine) {
        row.setAttribute('data-line-label', newLine);
      }
      row.setAttribute('data-line', newLine);
      changed.add(row.getAttribute('id'));
      rowMoves.push({ section, from: oldLine, to: newLine });
    }
    movedNumbers.set(section, { remap, ownRows });
  }

  // This editor's new grave points that lie inside a moved row move with it.
  for (const grave of elements) {
    if (grave.getAttribute('data-kind') !== 'grave') continue;
    const section = grave.getAttribute('data-section') ?? '';
    const moved = movedNumbers.get(section);
    if (!moved || !own.has(grave.getAttribute('id'))) continue;
    const oldLine = grave.getAttribute('data-line') ?? '';
    if (!moved.remap.has(oldLine)) continue;
    const point = { x: Number(grave.getAttribute('cx')), y: Number(grave.getAttribute('cy')) };
    const owner = moved.ownRows.find(
      (candidate) =>
        candidate.getAttribute('data-line') === moved.remap.get(oldLine) &&
        insidePolygon(point, polygonPoints(candidate)),
    );
    if (!owner) continue;
    grave.setAttribute('data-line', moved.remap.get(oldLine));
    changed.add(grave.getAttribute('id'));
  }

  // Roads and pathways: a clashing new data-id takes the next free number of its kind.
  const roadsByKind = new Map();
  for (const el of elements) {
    const kind = el.getAttribute('data-kind');
    if (kind !== 'road' && kind !== 'pathway') continue;
    if (!roadsByKind.has(kind)) roadsByKind.set(kind, []);
    roadsByKind.get(kind).push(el);
  }
  for (const list of roadsByKind.values()) {
    let next = Math.max(0, ...list.map((el) => Number(el.getAttribute('data-id')) || 0)) + 1;
    for (const el of list) {
      if (!own.has(el.getAttribute('id'))) continue;
      const number = el.getAttribute('data-id');
      const clash = list.some(
        (other) => others.has(other.getAttribute('id')) && other.getAttribute('data-id') === number,
      );
      if (!clash) continue;
      el.setAttribute('data-id', String(next));
      next += 1;
      changed.add(el.getAttribute('id'));
    }
  }

  return { changed: [...changed], rowMoves };
}

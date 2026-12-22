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
    ...[...remoteIds].filter((id) => localIds.has(id)),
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

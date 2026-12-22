import { diff, parse, serialize } from '../../../shared/svg/index.js';
import { ensureLayer } from '../../../shared/svg/layers.js';
import { walkElements } from '../../../shared/svg/xml.js';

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
    const localElement = localById.get(id);
    const remoteElement = remoteById.get(id);
    if (localElement && remoteElement) {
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
      if (localElement.textContent !== acknowledgedElement.textContent) {
        structuralLocalIds.add(id);
      }
      if (remoteElement.textContent !== acknowledgedElement.textContent) {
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
 * What the editor keeps after its own save returns. The server's returned map holds
 * this editor's sent changes plus anything others saved since. When others saved
 * nothing, the local document stays as it is. Otherwise the others' changes are
 * merged into the local document. When that can't be done safely, the local
 * document is kept and the base stays at the sent map, so the next save is checked
 * by the server again. The returned map is never the base for a document that was
 * not merged.
 *
 * @param {{ sentSvg: string, localSvg: string, returnedSvg: string }} input
 * @returns {{ svg: string, baseSvg: string, changed: boolean }}
 */
export function mergeAfterSave({ sentSvg, localSvg, returnedSvg }) {
  const others = diff(parse(sentSvg), parse(returnedSvg));
  if (others.added.length === 0 && others.removed.length === 0 && others.changed.length === 0) {
    return { svg: localSvg, baseSvg: returnedSvg, changed: false };
  }
  try {
    const result = mergeRemoteMap({
      acknowledgedSvg: sentSvg,
      localSvg,
      remoteSvg: returnedSvg,
    });
    if (result.conflicts.length === 0) {
      return { svg: result.svg, baseSvg: returnedSvg, changed: true };
    }
  } catch (err) {
    console.error('Merging after save failed:', err);
  }
  return { svg: localSvg, baseSvg: sentSvg, changed: false };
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

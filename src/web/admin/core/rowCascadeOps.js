/**
 * Row cascading operations: when one row's polygon is edited, automatically
 * adjust adjacent rows to maintain topological consistency.
 *
 * Row adjacency rules:
 * - Split rows (data-side="a" and "b") share a midline edge
 * - Sequential rows (same section, consecutive line numbers) may share an edge
 * - When row A's edge moves, any row B that shares that edge updates
 */

import { getPoints, setAttributesCommand, formatPoints } from './editOps.js';
import { resolve } from './editOps.js';
import { walkElements } from '../../../shared/svg/xml.js';

/**
 * Find all rows in the document that share an edge with the given row.
 * @param {Document} doc
 * @param {string} rowId - Element ID of the row being edited
 * @returns {Array<{ id: string, element: Element, sharedEdge: { start: number, end: number } }>}
 */
export function findAdjacentRows(doc, rowId) {
  const row = resolve(doc, rowId);
  if (!row || row.nodeName !== 'polygon') return [];

  const points = getPoints(row);
  if (!points || points.length < 3) return [];

  const section = row.getAttribute('data-section');
  const line = row.getAttribute('data-line');
  const side = row.getAttribute('data-side');

  if (!section || !line) return [];

  const adjacent = [];
  for (const candidate of walkElements(doc.documentElement)) {
    if (
      candidate.getAttribute('data-section') !== section ||
      !candidate.hasAttribute('data-line')
    ) {
      continue;
    }
    const candidateId = candidate.getAttribute('id');
    if (!candidateId || candidateId === rowId) continue;

    const candSide = candidate.getAttribute('data-side');
    const candLine = candidate.getAttribute('data-line');

    // Split pair: row-a and row-b of same line share the midline edge
    if (line === candLine && side && candSide && side !== candSide) {
      const sharedEdge = findSharedEdgeForSplitPair(row, candidate, side);
      if (sharedEdge) {
        adjacent.push({
          id: candidateId,
          element: candidate,
          sharedEdge,
          type: 'split-pair',
        });
      }
    }
  }

  return adjacent;
}

/**
 * For split pairs (side=a and side=b of same line), find the shared edge.
 * The midline is the shared boundary.
 * @param {Element} rowA
 * @param {Element} rowB
 * @param {string} _sideA - Either 'a' or 'b' (not used yet, reserved for future refinement)
 * @returns {{ start: number, end: number } | null}
 */
function findSharedEdgeForSplitPair(rowA, rowB, _sideA) {
  const midlineA = rowA.getAttribute('data-midline');
  const midlineB = rowB.getAttribute('data-midline');

  // Both rows must have the same midline
  if (!midlineA || !midlineB || midlineA !== midlineB) return null;

  const ptsA = getPoints(rowA);
  const ptsB = getPoints(rowB);
  if (!ptsA || !ptsB || ptsA.length < 3 || ptsB.length < 3) return null;

  // Find which edge of A matches the midline
  const midlinePts = midlineA.split(/[\s,]+/).map(Number);
  if (midlinePts.length < 4) return null;

  const midlineStart = { x: midlinePts[0], y: midlinePts[1] };
  const midlineEnd = { x: midlinePts[2], y: midlinePts[3] };

  for (let i = 0; i < ptsA.length; i++) {
    const p1 = ptsA[i];
    const p2 = ptsA[(i + 1) % ptsA.length];

    // Check if edge (p1, p2) matches midline endpoints
    const match1 =
      Math.abs(p1.x - midlineStart.x) < 1e-6 &&
      Math.abs(p1.y - midlineStart.y) < 1e-6 &&
      Math.abs(p2.x - midlineEnd.x) < 1e-6 &&
      Math.abs(p2.y - midlineEnd.y) < 1e-6;

    const match2 =
      Math.abs(p1.x - midlineEnd.x) < 1e-6 &&
      Math.abs(p1.y - midlineEnd.y) < 1e-6 &&
      Math.abs(p2.x - midlineStart.x) < 1e-6 &&
      Math.abs(p2.y - midlineStart.y) < 1e-6;

    if (match1 || match2) {
      return { start: i, end: (i + 1) % ptsA.length };
    }
  }

  return null;
}

/**
 * When a row's vertices are updated, cascade the change to adjacent rows.
 * This ensures shared edges remain perfectly aligned.
 * @param {Document} doc
 * @param {string} rowId - Element ID of the edited row
 * @param {Array<{ id: string, index: number, x: number, y: number }>} changedVertices
 * @returns {Array<{ command: Command, id: string }>} Array of cascading update commands
 */
export function calculateCascadingUpdates(doc, rowId, changedVertices) {
  const cascadeCommands = [];
  const adjacent = findAdjacentRows(doc, rowId);

  adjacent.forEach((adj) => {
    const adjRow = resolve(doc, adj.id);
    if (!adjRow) return;

    const adjPts = getPoints(adjRow);
    if (!adjPts || adjPts.length < 3) return;

    const srcRow = resolve(doc, rowId);
    const srcPts = getPoints(srcRow);
    if (!srcPts) return;

    // For each changed vertex in the source row, update corresponding vertex in adjacent row
    changedVertices.forEach((change) => {
      if (adj.type === 'split-pair') {
        // Find the corresponding vertex in the adjacent row (reverse order on shared edge)
        const srcEdgeStart = adj.sharedEdge.start;
        const srcEdgeEnd = adj.sharedEdge.end;

        // If the changed vertex is on the shared edge, mirror it to the adjacent row
        if (change.index === srcEdgeStart || change.index === srcEdgeEnd) {
          // Find the mirror vertex in adjacent row
          const mirrorIdx = findMirrorVertexInAdjacentRow(adjPts, adjRow, {
            x: change.x,
            y: change.y,
          });

          if (mirrorIdx !== -1) {
            const updatedPts = [...adjPts];
            updatedPts[mirrorIdx] = { x: change.x, y: change.y };

            cascadeCommands.push({
              id: adj.id,
              command: setAttributesCommand(
                doc,
                adj.id,
                { points: formatPoints(updatedPts) },
                `cascade-row:${rowId}`,
              ),
            });
          }
        }
      }
    });
  });

  return cascadeCommands;
}

/**
 * Find the vertex index in adjacent row that corresponds to a point.
 * @param {Array<{ x: number, y: number }>} adjPts
 * @param {Element} adjRow
 * @param {{ x: number, y: number }} point
 * @returns {number} Index of matching vertex, or -1 if not found
 */
function findMirrorVertexInAdjacentRow(adjPts, adjRow, point) {
  const eps = 1e-6;
  for (let i = 0; i < adjPts.length; i++) {
    const p = adjPts[i];
    if (Math.abs(p.x - point.x) < eps && Math.abs(p.y - point.y) < eps) {
      return i;
    }
  }
  return -1;
}

/**
 * When a row is moved (not just vertices updated), cascade to split-pair partner.
 * This handles the case where the user moves an entire row element.
 * @param {Document} doc
 * @param {string} rowId - Element ID of the moved row
 * @param {number} dx - X translation
 * @param {number} dy - Y translation
 * @returns {Array<{ command: Command, id: string }>} Array of cascading move commands
 */
export function calculateCascadingMoves(doc, rowId, dx, dy) {
  const cascadeCommands = [];
  const adjacent = findAdjacentRows(doc, rowId);

  adjacent.forEach((adj) => {
    if (adj.type === 'split-pair') {
      // Also move the split-pair partner
      const adjPts = getPoints(resolve(doc, adj.id));
      if (!adjPts) return;

      const movedPts = adjPts.map((p) => ({ x: p.x + dx, y: p.y + dy }));

      cascadeCommands.push({
        id: adj.id,
        command: setAttributesCommand(
          doc,
          adj.id,
          { points: formatPoints(movedPts) },
          `cascade-move:${rowId}`,
        ),
      });
    }
  });

  return cascadeCommands;
}

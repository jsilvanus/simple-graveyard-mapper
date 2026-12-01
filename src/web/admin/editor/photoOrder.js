/**
 * Order of a feature's photos (P11). The server orders photos by `sort`, then
 * creation time. Moving one photo up or down swaps it with its neighbour; the
 * plan gives every photo its position as its sort value, so a list that was
 * saved with equal or gapped values is made consistent in the same two writes.
 */

/**
 * @param {{ id: string }[]} photos in the current display order
 * @param {number} index position of the photo to move
 * @param {-1 | 1} direction -1 moves up, 1 moves down
 * @returns {{ id: string, sort: number }[]} the PATCH writes to make, or [] when the move is not possible
 */
export function reorderPlan(photos, index, direction) {
  const target = index + direction;
  if (!Number.isInteger(index) || index < 0 || index >= photos.length) return [];
  if (target < 0 || target >= photos.length) return [];
  const moved = photos[index];
  const neighbour = photos[target];
  return [
    { id: moved.id, sort: target },
    { id: neighbour.id, sort: index },
  ];
}

/**
 * @param {number} index
 * @param {number} count
 * @returns {{ up: boolean, down: boolean }} which move buttons are enabled
 */
export function moveAvailability(index, count) {
  return { up: index > 0, down: index < count - 1 };
}

/**
 * Grave widths of a row from the divider lines found in its straightened strip. Shared by the
 * editor's grave detection and the AI suggestions, so both store the same unit.
 */

/** Same unit as manual widths: the mean width is 2.1 (see DEFAULT_GRAVE_WIDTH). */
const MEAN_WIDTH = 2.1;

/**
 * Widths of `count` graves from the inner divider positions (pixels from the start of a strip
 * `length` pixels long). Lines stay in order and inside the strip.
 *
 * @param {number[]} lines inner divider positions, from the start
 * @param {number} length strip length in pixels
 * @param {number} count number of graves
 * @returns {string[]} one width per grave, four decimals
 */
export function gravesWidthsFromLines(lines, length, count) {
  // Edges run from the drawn start (0) to the drawn end (length); lines stay in order.
  const edges = [0];
  for (const line of lines) {
    edges.push(Math.min(length - 1, Math.max(edges[edges.length - 1] + 1, line)));
  }
  edges.push(length);
  return edges.slice(1).map((e, i) => (((e - edges[i]) / length) * count * MEAN_WIDTH).toFixed(4));
}

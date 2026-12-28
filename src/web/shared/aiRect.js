/**
 * The map rectangle of an area turned into background pixels: the arithmetic of the AI
 * mapping area, shared by the editor (in the browser) and the server (the MCP mapping run),
 * so both give the same pixels. Pure: no DOM, no state.
 */

/**
 * @param {{ x0: number, y0: number, x1: number, y1: number }} rect map rectangle
 * @param {{ dx: number, dy: number, scale?: number }} item the background's placement
 * @param {{ w: number, h: number }} dims the background image's size in pixels
 * @returns {{ x: number, y: number, width: number, height: number }} whole pixels inside the image
 */
export function bgRectOf(rect, item, dims) {
  const s = item.scale || 1;
  const x0 = Math.max(0, Math.floor((rect.x0 - item.dx) / s));
  const y0 = Math.max(0, Math.floor((rect.y0 - item.dy) / s));
  const x1 = Math.min(dims.w, Math.ceil((rect.x1 - item.dx) / s));
  const y1 = Math.min(dims.h, Math.ceil((rect.y1 - item.dy) / s));
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
}

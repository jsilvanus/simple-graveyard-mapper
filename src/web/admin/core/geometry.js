/**
 * Geometry utilities for path operations.
 */

import { parsePathCommands } from '../../../shared/svg/geometry.js';

/**
 * Extract points from an SVG path element's d attribute.
 * Handles M (move) and L (line) commands, ignoring other command types.
 * @param {Element} pathElement
 * @returns {{ x: number, y: number }[]}
 */
export function getPathPoints(pathElement) {
  const d = pathElement.getAttribute('d');
  if (!d) return [];

  const points = [];
  let current = { x: 0, y: 0 };
  for (const { cmd, args } of parsePathCommands(d)) {
    const relative = cmd === cmd.toLowerCase();
    const kind = cmd.toUpperCase();
    const coordinate = (x, y) => ({
      x: relative ? current.x + x : x,
      y: relative ? current.y + y : y,
    });
    if (kind === 'M' || kind === 'L' || kind === 'T') {
      const width = 2;
      for (let index = 0; index + 1 < args.length; index += width) {
        current = coordinate(args[index], args[index + 1]);
        points.push({ ...current });
      }
    } else if (kind === 'H') {
      for (const x of args) {
        current = { x: relative ? current.x + x : x, y: current.y };
        points.push({ ...current });
      }
    } else if (kind === 'V') {
      for (const y of args) {
        current = { x: current.x, y: relative ? current.y + y : y };
        points.push({ ...current });
      }
    } else if (kind === 'Q' || kind === 'S') {
      for (let index = 0; index + 3 < args.length; index += 4) {
        current = coordinate(args[index + 2], args[index + 3]);
        points.push({ ...current });
      }
    } else if (kind === 'C') {
      for (let index = 0; index + 5 < args.length; index += 6) {
        current = coordinate(args[index + 4], args[index + 5]);
        points.push({ ...current });
      }
    } else if (kind === 'Z') {
      if (points.length) current = points[0];
    }
  }

  return points;
}

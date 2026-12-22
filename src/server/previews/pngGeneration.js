/**
 * Helpers shared by the preview code. The PNG itself is rendered by renderer.js
 * (sharp, no browser).
 */

import crypto from 'crypto';

/**
 * Calculate SHA-256 hash of SVG content for cache validation.
 * @param {string} svgContent
 * @returns {string} Hex-encoded SHA-256 hash
 */
export function calculateSvgHash(svgContent) {
  return crypto.createHash('sha256').update(svgContent).digest('hex');
}

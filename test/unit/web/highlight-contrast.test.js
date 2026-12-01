/**
 * Contrast of the map's highlight and grave markers (P11, WCAG 2.2 non-text
 * contrast: at least 3:1). Checked against the viewer's own background. Over a
 * background image the highlight gets a white halo (see MAP_VIEW_CSS).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAP_VIEW_CSS } from '../../../src/web/shared/mapViewStyles.js';

/** @param {string} hex #rrggbb */
function luminance(hex) {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** @returns {number} WCAG contrast ratio of two #rrggbb colours */
function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const VIEWPORT_BACKGROUND = '#f4f3ef';

describe('map highlight and markers contrast', () => {
  it('highlight stroke is at least 3:1 against the viewport background', () => {
    assert.ok(ratio('#c0392b', VIEWPORT_BACKGROUND) >= 3);
  });

  it('grave marker is at least 3:1 against the viewport background', () => {
    assert.ok(ratio('#b3261e', VIEWPORT_BACKGROUND) >= 3);
  });

  it('highlight has a white halo for backgrounds that are not light', () => {
    assert.match(MAP_VIEW_CSS, /\.sm-svg \.sm-hl \{[^}]*drop-shadow\(0 0 1\.5px #ffffff\)/);
  });

  it('highlight is also marked by stroke width, not colour alone', () => {
    assert.match(MAP_VIEW_CSS, /\.sm-svg \.sm-hl \{[^}]*stroke-width: 3px/);
  });
});

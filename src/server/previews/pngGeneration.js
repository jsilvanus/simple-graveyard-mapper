/**
 * PNG preview generation for graveyards.
 *
 * Renders SVG to B&W PNG for public search/display.
 * Uses Sharp for lightweight image processing.
 */

import sharp from 'sharp';
import crypto from 'crypto';

/**
 * Generate PNG preview from SVG content using Playwright + Sharp.
 *
 * @param {string} svgContent - SVG XML content
 * @param {Object} options
 * @param {number} [options.width] - Width in pixels (default 1600)
 * @param {number} [options.height] - Height in pixels (default 1200)
 * @param {number} [options.scale] - Device pixel ratio (default 1)
 * @returns {Promise<{ pngBuffer: Buffer, widthPx: number, heightPx: number, fileSizeBytes: number, generationMs: number }>}
 */
export async function generatePngFromSvg(svgContent, options = {}) {
  const { width = 1600, height = 1200, scale = 1 } = options;
  const startTime = Date.now();

  const preparedSvg = prepareSvgForPreview(svgContent);
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(preparedSvg).toString('base64')}`;

  // Playwright is a dev dependency: it is loaded only when a preview is made,
  // so the module (and publishing, which imports it) works without it.
  const { chromium } = await import('playwright');
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.createBrowserContext();
    const page = await context.newPage({
      viewport: { width, height },
      deviceScaleFactor: scale,
    });

    // Load and render SVG
    await page.goto(dataUrl, { waitUntil: 'networkidle' });

    // Take screenshot
    const screenshot = await page.screenshot({
      type: 'png',
      fullPage: false,
    });

    // Convert to grayscale and optimize
    const pngBuffer = await sharp(screenshot)
      .grayscale()
      .png({ quality: 90, effort: 9 })
      .toBuffer();

    await context.close();
    await browser.close();

    const generationMs = Date.now() - startTime;

    return {
      pngBuffer,
      widthPx: width,
      heightPx: height,
      fileSizeBytes: pngBuffer.length,
      generationMs,
    };
  } catch (error) {
    if (browser) await browser.close().catch(() => {});
    throw error;
  }
}

/**
 * Calculate SHA-256 hash of SVG content for cache validation.
 * @param {string} svgContent
 * @returns {string} Hex-encoded SHA-256 hash
 */
export function calculateSvgHash(svgContent) {
  return crypto.createHash('sha256').update(svgContent).digest('hex');
}

/**
 * Prepare SVG for PNG rendering by optimizing for grayscale display.
 * - Remove editor state attributes
 * - Remove scripts and event handlers
 * - Reduce background opacity for visibility
 * - Keep graves, entry/headstone lines visible
 *
 * @param {string} svgContent
 * @returns {string} Optimized SVG
 */
export function prepareSvgForPreview(svgContent) {
  let svg = svgContent;

  // Remove scripts
  svg = svg.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');

  // Remove event handlers
  svg = svg.replace(/\s+on\w+\s*=\s*"[^"]*"/gi, '');

  // Remove comments
  svg = svg.replace(/<!--[\s\S]*?-->/g, '');

  // Remove editor state attributes
  svg = svg.replace(
    /\s+data-(?:owner|vertex|row-polygon|grave-widths|entry-line|headstone-line-segment)\s*=\s*"[^"]*"/gi,
    '',
  );

  // Optimize background layer opacity for better visibility
  // Set to 0.3 so the map image shows but doesn't overwhelm
  svg = svg.replace(
    /data-layer="background"[^>]*data-opacity="[^"]*"/,
    'data-layer="background" data-opacity="0.3"',
  );
  svg = svg.replace(
    /data-opacity="[^"]*"[^>]*data-layer="background"/,
    'data-opacity="0.3" data-layer="background"',
  );

  return svg;
}

/**
 * Error thrown by the SVG core. `code` is a short machine-readable reason and
 * `violations` lists individual problems when there are several.
 */
export class SvgError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, violations?: unknown[] }} [options]
   */
  constructor(message, { code = 'invalid', violations = [] } = {}) {
    super(message);
    this.name = 'SvgError';
    this.code = code;
    this.violations = violations;
  }
}

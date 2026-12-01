/**
 * Turns a database or validation error into a one-line message for the terminal.
 *
 * @param {unknown} err
 * @returns {string}
 */
export function describeError(err) {
  if (err && typeof err === 'object' && err.code === '23505') {
    return 'A record with this slug already exists.';
  }
  return err instanceof Error ? err.message : String(err);
}

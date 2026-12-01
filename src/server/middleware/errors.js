/** Error with an HTTP status. Messages are shown to clients only when `expose` is true. */
export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {{ expose?: boolean }} [options]
   */
  constructor(status, message, { expose = true } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.expose = expose;
  }
}

/** @type {import('express').RequestHandler} */
export function notFoundHandler(_req, res) {
  res.status(404).json({ error: 'Not found' });
}

/**
 * JSON error handler. Server errors hide their message in production.
 *
 * @param {{ config: { isProduction: boolean }, logger: import('pino').Logger }} deps
 * @returns {import('express').ErrorRequestHandler}
 */
export function createErrorHandler({ config, logger }) {
  return function errorHandler(err, req, res, next) {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status =
      Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) {
      (req.log ?? logger).error({ err }, 'unhandled error');
    }
    const exposeMessage = status < 500 ? err.expose !== false : !config.isProduction;
    res.status(status).json({ error: exposeMessage ? err.message : 'Internal server error' });
  };
}

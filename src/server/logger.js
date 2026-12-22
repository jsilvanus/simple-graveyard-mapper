import pino from 'pino';

/**
 * @param {string} [level]
 * @returns {import('pino').Logger}
 */
export function createLogger(level = 'info', destination = undefined) {
  return pino(
    {
      level,
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
    },
    destination,
  );
}

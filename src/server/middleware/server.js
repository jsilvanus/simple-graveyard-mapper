/** Limits on the HTTP server itself, so slow or stalled clients cannot hold sockets. */
export const SERVER_TIMEOUTS = Object.freeze({
  /** Time to receive the complete request headers. */
  headersTimeoutMs: 20_000,
  /** Time to receive the complete request, including a 6 MB map save. */
  requestTimeoutMs: 60_000,
});

/**
 * @param {import('node:http').Server} server
 * @returns {import('node:http').Server} the same server, configured
 */
export function configureServer(server) {
  server.headersTimeout = SERVER_TIMEOUTS.headersTimeoutMs;
  server.requestTimeout = SERVER_TIMEOUTS.requestTimeoutMs;
  return server;
}

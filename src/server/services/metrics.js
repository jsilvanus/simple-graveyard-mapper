import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

/**
 * Creates an isolated Prometheus registry with default process metrics and
 * HTTP request metrics.
 *
 * @returns {{ registry: Registry, middleware: import('express').RequestHandler }}
 */
export function createMetrics() {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });

  const requests = new Counter({
    name: 'sigma_http_requests_total',
    help: 'HTTP requests handled, by method, route template and status',
    labelNames: ['method', 'route', 'status'],
    registers: [registry],
  });

  const duration = new Histogram({
    name: 'sigma_http_request_duration_seconds',
    help: 'HTTP request duration in seconds',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
    registers: [registry],
  });

  /** @type {import('express').RequestHandler} */
  function middleware(req, res, next) {
    const stopTimer = duration.startTimer();
    res.on('finish', () => {
      const labels = {
        method: req.method,
        route: req.route?.path ?? 'unmatched',
        status: String(res.statusCode),
      };
      requests.inc(labels);
      stopTimer(labels);
    });
    next();
  }

  return { registry, middleware };
}

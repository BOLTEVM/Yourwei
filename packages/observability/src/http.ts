import { timingSafeEqual } from 'node:crypto';
import type { Logger } from './logger.js';
import { PROMETHEUS_CONTENT_TYPE, type Metrics } from './metrics.js';

export const REQUEST_ID_HEADER = 'x-request-id';
/** Incoming ids are passed through only when they look like ids (no header/log injection). */
const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const KNOWN_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

export const HTTP_DURATION_BUCKETS: readonly number[] = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

export function requestIdFor(req: Request, generate: () => string = () => crypto.randomUUID()): string {
  const incoming = req.headers.get(REQUEST_ID_HEADER);
  return incoming && REQUEST_ID_RE.test(incoming) ? incoming : generate();
}

export interface RequestObserverOptions<A extends unknown[]> {
  /**
   * Maps a request to a bounded route label, e.g. '/api/commerce/orders/:id'.
   * Never return the raw path. Default: every request is labelled 'all'.
   */
  route?: (req: Request, ...rest: A) => string;
  /** Metric name prefix. Default 'http'. */
  prefix?: string;
  /** Request id generator. Default crypto.randomUUID. */
  generateId?: () => string;
  /** Clock in ms. Default performance.now. */
  now?: () => number;
}

export type FetchHandler<A extends unknown[]> = (req: Request, ...rest: A) => Response | Promise<Response>;

/** Copies a response with one extra header (fetch() responses have immutable headers). */
function withHeader(res: Response, name: string, value: string): Response {
  try {
    res.headers.set(name, value);
    return res;
  } catch {
    const headers = new Headers(res.headers);
    headers.set(name, value);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
}

/**
 * Wraps a fetch handler: records `<prefix>_requests_total{method,route,status}`
 * and `<prefix>_request_duration_seconds{method,route}`, echoes/creates
 * X-Request-Id on the response, logs thrown errors (and 5xx) with the request id,
 * and turns a thrown error into a 500 that names the request id.
 */
export function requestObserver<A extends unknown[] = []>(
  metrics: Metrics,
  logger: Logger,
  opts: RequestObserverOptions<A> = {},
): (handler: FetchHandler<A>) => (req: Request, ...rest: A) => Promise<Response> {
  const prefix = opts.prefix ?? 'http';
  const total = metrics.counter(`${prefix}_requests_total`, 'HTTP requests by method, route and status.', ['method', 'route', 'status']);
  const duration = metrics.histogram(`${prefix}_request_duration_seconds`, 'HTTP request duration in seconds.', ['method', 'route'], HTTP_DURATION_BUCKETS);
  const errors = metrics.counter(`${prefix}_request_errors_total`, 'HTTP handlers that threw.', ['method', 'route']);
  const now = opts.now ?? (() => performance.now());

  return (handler) => async (req, ...rest) => {
    const start = now();
    const requestId = requestIdFor(req, opts.generateId);
    const method = KNOWN_METHODS.has(req.method) ? req.method : 'OTHER';
    let route = 'all';
    try {
      route = opts.route ? opts.route(req, ...rest) : 'all';
    } catch {
      route = 'unrouted';
    }
    let res: Response;
    try {
      res = await handler(req, ...rest);
    } catch (e) {
      errors.inc({ method, route });
      logger.error('request handler threw', { requestId, method, route, error: e });
      res = new Response(JSON.stringify({ error: 'internal_error', requestId }), {
        status: 500,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }
    const secs = (now() - start) / 1000;
    total.inc({ method, route, status: res.status });
    duration.observe({ method, route }, secs);
    if (res.status >= 500) {
      logger.warn('request failed', { requestId, method, route, status: res.status, durationMs: Math.round(secs * 1000) });
    }
    return withHeader(res, REQUEST_ID_HEADER, requestId);
  };
}

export interface MetricsRouteOptions {
  /** Bearer token required on every scrape. Must be >= 16 chars. */
  token: string;
  /** Path. Default '/__metrics'. */
  path?: string;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) {
    timingSafeEqual(ab, ab);
    return false;
  }
  return timingSafeEqual(ab, bb);
}

/**
 * GET /__metrics guarded by `Authorization: Bearer <token>`. Returns null for
 * any other path so it can sit in front of an existing router.
 */
export function metricsRoute(metrics: Metrics, opts: MetricsRouteOptions): (req: Request) => Response | null {
  if (typeof opts.token !== 'string' || opts.token.length < 16) {
    throw new Error('metricsRoute requires a bearer token of at least 16 characters');
  }
  const path = opts.path ?? '/__metrics';
  const expected = `Bearer ${opts.token}`;
  return (req) => {
    if (new URL(req.url).pathname !== path) return null;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    }
    const auth = req.headers.get('authorization') ?? '';
    if (!safeEqual(auth, expected)) {
      return new Response('Unauthorized', { status: 401, headers: { 'www-authenticate': 'Bearer realm="metrics"' } });
    }
    return new Response(req.method === 'HEAD' ? null : metrics.toPrometheus(), {
      status: 200,
      headers: { 'content-type': PROMETHEUS_CONTENT_TYPE, 'cache-control': 'no-store' },
    });
  };
}

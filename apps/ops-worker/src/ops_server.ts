import { metricsRoute, type Logger, type Metrics } from '@yourwei/observability';
import type { Scheduler } from './scheduler.js';

export interface OpsHandlerOptions {
  scheduler: Scheduler;
  metrics: Metrics;
  logger: Logger;
  /** Bearer token for /__metrics. Without one, /__metrics answers 404. */
  metricsToken?: string;
}

/**
 * GET /__healthz -> 200 {status:'ok', jobs:[...]} while running, 503 while
 * stopping. Job failures do not fail health (alert on
 * ops_job_last_success_timestamp_seconds instead); a dead process is what
 * health catches.
 */
export function createOpsHandler(opts: OpsHandlerOptions): (req: Request) => Response {
  const metrics = opts.metricsToken ? metricsRoute(opts.metrics, { token: opts.metricsToken }) : null;
  return (req) => {
    const url = new URL(req.url);
    if (url.pathname === '/__healthz') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method Not Allowed', { status: 405 });
      const stopping = opts.scheduler.isStopping;
      return Response.json(
        { status: stopping ? 'stopping' : 'ok', jobs: opts.scheduler.status() },
        { status: stopping ? 503 : 200, headers: { 'cache-control': 'no-store' } },
      );
    }
    if (url.pathname === '/__metrics') {
      return metrics?.(req) ?? new Response('Not Found', { status: 404 });
    }
    return new Response('Not Found', { status: 404 });
  };
}

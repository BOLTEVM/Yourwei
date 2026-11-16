import type { DrainResult, OutboxStatus } from '@yourwei/notifications';
import type { Metrics } from '@yourwei/observability';
import type { Job } from '../scheduler.js';

export interface Drainable {
  drainOutbox(limit?: number): Promise<DrainResult>;
  outbox: { counts(): Record<OutboxStatus, number> };
}

/** Every minute: send due outbox rows; export queue depth and dead letters. */
export function drainNotificationsJob(deps: { notifier: Drainable; metrics: Metrics; batch?: number; intervalMs?: number }): Job {
  const sent = deps.metrics.counter('ops_notifications_total', 'Outbox deliveries by result.', ['result']);
  const depth = deps.metrics.gauge('ops_notification_outbox', 'Outbox rows by status.', ['status']);
  return {
    name: 'drainNotifications',
    intervalMs: deps.intervalMs ?? 60_000,
    jitterMs: 5_000,
    async run({ signal }) {
      const total: DrainResult = { claimed: 0, sent: 0, retried: 0, dead: 0 };
      const batch = deps.batch ?? 50;
      // Keep draining full batches, but stop on shutdown.
      for (let i = 0; i < 20 && !signal.aborted; i++) {
        const r = await deps.notifier.drainOutbox(batch);
        total.claimed += r.claimed; total.sent += r.sent; total.retried += r.retried; total.dead += r.dead;
        if (r.claimed < batch) break;
      }
      if (total.sent) sent.inc({ result: 'sent' }, total.sent);
      if (total.retried) sent.inc({ result: 'retry' }, total.retried);
      if (total.dead) sent.inc({ result: 'dead' }, total.dead);
      const counts = deps.notifier.outbox.counts();
      for (const [status, n] of Object.entries(counts)) depth.set({ status }, n);
      if (total.dead > 0) throw new Error(`${total.dead} notification(s) dead-lettered this run (sent ${total.sent})`);
      return { ...total, pending: counts.pending, deadLetters: counts.dead };
    },
  };
}

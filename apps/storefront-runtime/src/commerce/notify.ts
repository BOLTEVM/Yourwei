import { isValidEmail, type NotificationTemplate, type SendOptions } from '@yourwei/notifications';
import { createNullLogger, type Logger, type Metrics } from '@yourwei/observability';
import type { OrderPaidEvent } from './types';

/**
 * Turns "order became paid" into outbox rows. The edge only ENQUEUES; the
 * ops-worker drains the shared YOURWEI_DB_PATH outbox and talks to the mail
 * provider.
 *
 *   order_paid          -> buyer (order email, else the booking email) and merchant (manifest.contactEmail)
 *   booking_confirmed   -> buyer and merchant, per confirmed booking on the order
 *
 * Idempotency keys are `order_paid:<orderId>:<buyer|merchant>` and
 * `booking_confirmed:<bookingId>:<buyer|merchant>`, so a replayed webhook or a
 * second confirm is a no-op in the outbox even if the hook ran twice.
 * Buyer links point at the store's own domain (/order/<id>?t=<token>) and are
 * only built when the event carries the store's verified host.
 *
 * Never throws: each recipient is attempted independently; failures are logged
 * (without addresses or tokens) and counted.
 */

export interface OrderPaidNotifierOptions {
  /** `createNotifier(...)` (only enqueue is used). */
  notifier: { enqueue(n: SendOptions): Promise<{ id: number; deduped: boolean }> };
  /** Live manifest source (PublishedSiteStore). */
  catalog: {
    getLive(storeId: string): Promise<{
      storeId: string;
      storeName: string;
      contactEmail?: string;
      services: Array<{ serviceId: string; title: string; durationMinutes: number; timezone: string }>;
    } | undefined>;
  };
  /** Builds `/order/<id>?t=<token>`; without it emails carry no order link. */
  orderPath?: (orderId: string) => string;
  metrics?: Metrics;
  logger?: Logger;
}

type Role = 'buyer' | 'merchant';

/** Removes anything address- or token-shaped from an error message before it is logged. */
function scrub(msg: string): string {
  return msg
    .replace(/[^\s@<>"']+@[^\s@<>"']+/g, '[email]')
    .replace(/([?&]t=)[^\s&"']+/g, '$1[token]')
    .replace(/0x[0-9a-fA-F]{40,}/g, '[hex]')
    .slice(0, 300);
}

export function createOrderPaidNotifier(opts: OrderPaidNotifierOptions): (ev: OrderPaidEvent) => Promise<void> {
  const log = opts.logger ?? createNullLogger('order-notify');
  const enqueued = opts.metrics?.counter('yourwei_notifications_enqueued_total', 'Notifications enqueued by the edge.', ['template', 'role', 'deduped']);
  const failed = opts.metrics?.counter('yourwei_notifications_enqueue_failures_total', 'Notifications the edge could not enqueue.', ['template', 'role']);
  const skipped = opts.metrics?.counter('yourwei_notifications_skipped_total', 'Notifications not attempted, by reason.', ['template', 'role', 'reason']);

  async function put(template: NotificationTemplate, role: Role, to: string | null | undefined, key: string, data: Record<string, unknown>, orderId: string) {
    if (!to || !isValidEmail(to.trim())) {
      skipped?.inc({ template, role, reason: 'no_recipient' });
      return;
    }
    try {
      const r = await opts.notifier.enqueue({ to, template, data, idempotencyKey: key });
      enqueued?.inc({ template, role, deduped: r.deduped ? 'true' : 'false' });
    } catch (e) {
      failed?.inc({ template, role });
      log.error('notification enqueue failed', {
        template,
        role,
        orderId,
        errorName: e instanceof Error ? e.name : 'unknown',
        error: e instanceof Error ? scrub(e.message) : 'unknown',
      });
    }
  }

  return async (ev) => {
    const { order } = ev;
    let manifest: Awaited<ReturnType<OrderPaidNotifierOptions['catalog']['getLive']>>;
    try {
      manifest = await opts.catalog.getLive(ev.storeId);
    } catch (e) {
      failed?.inc({ template: 'order_paid', role: 'all' });
      log.error('notification manifest lookup failed', { orderId: order.orderId, error: e instanceof Error ? scrub(e.message) : 'unknown' });
      return;
    }
    if (!manifest || manifest.storeId !== ev.storeId) {
      skipped?.inc({ template: 'order_paid', role: 'all', reason: 'store_unpublished' });
      log.warn('order paid but store has no live manifest; no notification', { orderId: order.orderId });
      return;
    }
    if (!ev.host) {
      // Templates need the store domain, and links must be on it.
      skipped?.inc({ template: 'order_paid', role: 'all', reason: 'no_store_domain' });
      log.warn('order paid but the store domain is unknown; no notification', { orderId: order.orderId, rail: ev.rail });
      return;
    }
    const host = ev.host;
    let orderUrl: string | undefined;
    if (opts.orderPath) {
      try {
        orderUrl = `https://${host}${opts.orderPath(order.orderId)}`;
      } catch (e) {
        log.warn('order link could not be built', { orderId: order.orderId, error: e instanceof Error ? scrub(e.message) : 'unknown' });
      }
    }
    const buyerEmail = order.email ?? ev.bookings.find((b) => b.email)?.email ?? null;
    const base = {
      storeName: manifest.storeName,
      storeDomain: host,
      orderId: order.orderId,
      totalCents: order.totalCents,
      currency: order.currency,
      lines: order.lines.slice(0, 200).map((l) => ({ title: l.title, qty: l.qty, lineCents: l.lineCents })),
    };

    await put('order_paid', 'buyer', buyerEmail, `order_paid:${order.orderId}:buyer`, orderUrl ? { ...base, orderUrl } : base, order.orderId);
    await put('order_paid', 'merchant', manifest.contactEmail, `order_paid:${order.orderId}:merchant`, base, order.orderId);

    for (const b of ev.bookings) {
      if (b.status !== 'confirmed') {
        skipped?.inc({ template: 'booking_confirmed', role: 'all', reason: `booking_${b.status === 'conflict' ? 'conflict' : 'not_confirmed'}` });
        if (b.status === 'conflict') log.warn('paid booking conflicts with another booking', { orderId: order.orderId, bookingId: b.bookingId });
        continue;
      }
      const svc = manifest.services.find((s) => s.serviceId === b.serviceId);
      const data = {
        storeName: manifest.storeName,
        storeDomain: host,
        bookingId: b.bookingId,
        serviceTitle: svc?.title ?? order.lines.find((l) => l.productId === b.serviceId)?.title ?? 'Booking',
        start: b.startMs,
        timezone: svc?.timezone ?? 'UTC',
        durationMinutes: Math.max(1, Math.round((b.endMs - b.startMs) / 60_000)),
      };
      await put('booking_confirmed', 'buyer', b.email || buyerEmail, `booking_confirmed:${b.bookingId}:buyer`, orderUrl ? { ...data, bookingUrl: orderUrl } : data, order.orderId);
      await put('booking_confirmed', 'merchant', manifest.contactEmail, `booking_confirmed:${b.bookingId}:merchant`, data, order.orderId);
    }
  };
}

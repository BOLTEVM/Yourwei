import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  PageLayoutTreeSchema,
  copyFooterForPage,
  copyHeaderForPage,
  findPage,
  minimalFooter,
  minimalHeader,
  type PageLayoutTree,
  type RichTextNode,
  type SiteManifest,
} from '@yourwei/site-builder';
import type { BookingRecord, OrderRecord } from './commerce/order_store';

/**
 * Buyer order links: GET /order/<orderId>?t=<token> on the store's own domain.
 *
 * The token is `<expiry, base36 unix seconds>.<HMAC-SHA256(secret, purpose|orderId|expiry), base64url>`.
 * It is issued in the Stripe success redirect and in the order_paid email and
 * is the only thing that lets a buyer read their order lines. A missing,
 * tampered, foreign or expired token is indistinguishable from an unknown
 * order: 404.
 */

export const ORDER_ID_RE = /^ord_[0-9a-f]{32}$/;
const TOKEN_RE = /^([0-9a-z]{1,11})\.([A-Za-z0-9_-]{43})$/;
const PURPOSE = 'yourwei-order-link:v1';
export const DEFAULT_ORDER_LINK_TTL_MS = 180 * 24 * 60 * 60 * 1000;

export interface OrderLinkSigner {
  /** A fresh token for `orderId`, valid for the configured TTL. */
  issue(orderId: string): string;
  verify(orderId: string, token: string | null | undefined): boolean;
  /** `/order/<orderId>?t=<token>` */
  path(orderId: string): string;
}

export interface OrderLinkOptions {
  /** YOURWEI_ORDER_LINK_SECRET; at least 32 characters. */
  secret: string;
  /** Default 180 days. */
  ttlMs?: number;
  now?: () => number;
}

export function createOrderLinkSigner(opts: OrderLinkOptions): OrderLinkSigner {
  if (typeof opts.secret !== 'string' || opts.secret.length < 32) {
    throw new Error('Order link secret must be at least 32 characters');
  }
  const ttlMs = opts.ttlMs ?? DEFAULT_ORDER_LINK_TTL_MS;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('Order link ttlMs must be positive');
  const now = opts.now ?? Date.now;
  const mac = (orderId: string, exp: string) =>
    createHmac('sha256', opts.secret).update(`${PURPOSE}\0${orderId}\0${exp}`).digest('base64url');

  const issue = (orderId: string): string => {
    if (!ORDER_ID_RE.test(orderId)) throw new Error('Invalid order id');
    const exp = Math.floor((now() + ttlMs) / 1000).toString(36);
    return `${exp}.${mac(orderId, exp)}`;
  };

  return {
    issue,
    verify(orderId, token) {
      if (typeof token !== 'string' || !ORDER_ID_RE.test(orderId)) return false;
      const m = TOKEN_RE.exec(token);
      if (!m) return false;
      const exp = m[1]!;
      const expected = Buffer.from(mac(orderId, exp));
      const given = Buffer.from(m[2]!);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
      return parseInt(exp, 36) * 1000 > now();
    },
    path: (orderId) => `/order/${orderId}?t=${issue(orderId)}`,
  };
}

const STATUS_TEXT: Record<string, { heading: string; body: string }> = {
  pending_payment: { heading: 'Awaiting payment', body: 'We have not received the payment for this order yet. If you just paid, this page updates once the payment is confirmed.' },
  paid: { heading: 'Paid', body: 'Your payment was received. The store will be in touch about delivery.' },
  fulfilled: { heading: 'Fulfilled', body: 'This order has been fulfilled.' },
  refunded: { heading: 'Refunded', body: 'This order was refunded.' },
  cancelled: { heading: 'Cancelled', body: 'This order was cancelled. Nothing was charged for it.' },
  expired: { heading: 'Expired', body: 'This order expired before it was paid. Nothing was charged for it.' },
};

const BOOKING_TEXT: Record<string, string> = {
  held: 'held, waiting for the deposit',
  confirmed: 'confirmed',
  released: 'released',
  conflict: 'needs attention: the store will contact you to reschedule',
};

/** Display only; amounts stay integer cents everywhere else. */
export function formatUsd(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const a = Math.abs(Math.trunc(cents));
  const dollars = Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$${dollars}.${String(a % 100).padStart(2, '0')}`;
}

function formatWhen(ms: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'full', timeStyle: 'short' }).format(new Date(ms)) + ` (${timeZone})`;
  } catch {
    return new Date(ms).toISOString();
  }
}

/**
 * The buyer's order page as a PageLayoutTree in the store's theme. Text only
 * goes through RICH_TEXT nodes, which the compiler escapes.
 */
export function buildOrderPage(m: SiteManifest, order: OrderRecord, bookings: BookingRecord[] = []): PageLayoutTree {
  const home = findPage(m, 'home');
  const slug = 'order';
  const status = STATUS_TEXT[order.status] ?? { heading: 'Status unknown', body: 'Contact the store about this order.' };
  const nodes: RichTextNode[] = [
    { kind: 'paragraph', text: `Order ${order.orderId}` },
    { kind: 'heading', level: 2, text: status.heading },
    { kind: 'paragraph', text: status.body },
    { kind: 'heading', level: 2, text: 'Items' },
    {
      kind: 'list',
      ordered: false,
      items: order.lines.slice(0, 100).map((l) => `${l.qty} × ${l.title}: ${formatUsd(l.lineCents)}`.slice(0, 2000)),
    },
    { kind: 'paragraph', text: `Total: ${formatUsd(order.totalCents)} ${order.currency}` },
  ];
  if (bookings.length > 0) {
    const tz = (id: string) => m.services.find((s) => s.serviceId === id)?.timezone ?? 'UTC';
    nodes.push({ kind: 'heading', level: 2, text: 'Booking' });
    nodes.push({
      kind: 'list',
      ordered: false,
      items: bookings.slice(0, 20).map((b) => `${formatWhen(b.startMs, tz(b.serviceId))}: ${BOOKING_TEXT[b.status] ?? b.status}`),
    });
  }
  nodes.push({ kind: 'note', text: 'Keep this link private: anyone with it can see this order.' });
  nodes.push({ kind: 'link', text: `Back to ${m.storeName}`, href: '/' });

  const now = Date.now();
  return PageLayoutTreeSchema.parse({
    version: '1.0.0',
    pageId: `page_${slug}`,
    storeId: m.storeId,
    slug,
    title: 'Your order',
    seo: { title: `Your order | ${m.storeName}`.slice(0, 70), description: '', keywords: [], robots: 'noindex, nofollow' },
    themeConfig: structuredClone(home ? home.themeConfig : m.pages[0]!.themeConfig),
    header: home ? copyHeaderForPage(home.header) : minimalHeader(m.storeName, slug),
    blocks: [
      { id: `${slug}_status`, type: 'RICH_TEXT', order: 1, visible: true, props: { heading: 'Your order', headingTag: 'h1', nodes, maxWidth: 'narrow' } },
    ],
    footer: home ? copyFooterForPage(home.footer) : minimalFooter(m.storeName, slug),
    createdAt: now,
    updatedAt: now,
  });
}

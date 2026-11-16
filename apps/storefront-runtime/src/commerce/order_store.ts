import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { ServiceBookingCalendar } from '@yourwei/fulfillment';
import { canTransition, type OrderStatus } from '@yourwei/payment-rails';

export interface OrderLine {
  /** productId, or serviceId for a booking deposit. */
  productId: string;
  kind: 'product' | 'service';
  title: string;
  qty: number;
  unitCents: number;
  lineCents: number;
}

export interface CryptoPaymentInfo {
  chainId: number;
  escrowAddress: `0x${string}`;
  escrowId: `0x${string}`;
  nonce: `0x${string}`;
  merchant: `0x${string}`;
  buyer: `0x${string}`;
  /** Decimal string of the quoted wei. */
  quotedWei: string;
  rateSource: string;
  quoteExpiresAt: number;
  carrierOracleRequired: boolean;
  timeoutSeconds: number;
}

export type PaymentRail = 'fiat' | 'crypto';

export interface OrderRecord {
  orderId: string;
  storeId: string;
  status: OrderStatus;
  rail: PaymentRail | null;
  email: string | null;
  currency: 'USD';
  totalCents: number;
  lines: OrderLine[];
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  paidAt: number | null;
  paymentRef: string | null;
  stripeSessionId: string | null;
  stripeCheckoutUrl: string | null;
  crypto: CryptoPaymentInfo | null;
}

export type BookingStatus = 'held' | 'confirmed' | 'released' | 'conflict';

export interface BookingRecord {
  bookingId: string;
  orderId: string;
  storeId: string;
  serviceId: string;
  startMs: number;
  endMs: number;
  status: BookingStatus;
  email: string;
  holdExpiresAt: number;
  createdAt: number;
}

export interface CreateOrderInput {
  storeId: string;
  lines: OrderLine[];
  totalCents: number;
  expiresAt: number;
  email?: string | null;
  /** Tracked stock per productId; untracked products are absent. */
  inventory: Record<string, number>;
  now: number;
}

export interface CreateBookingHoldInput {
  storeId: string;
  serviceId: string;
  startMs: number;
  endMs: number;
  bufferMinutes: number;
  email: string;
  line: OrderLine;
  holdExpiresAt: number;
  now: number;
}

export interface MarkPaidInput {
  orderId: string;
  rail: PaymentRail;
  reference: string;
  now: number;
  /** Accept payment on an order that lapsed to `expired` (money was captured in time). */
  allowFromExpired?: boolean;
  /** Recorded in the same transaction; a repeat returns `duplicate: true` and changes nothing. */
  webhookEvent?: { provider: string; eventId: string };
  /** Unique on-chain payment (one tx can pay one order). */
  txHash?: string;
}

export interface MarkPaidResult {
  changed: boolean;
  duplicate: boolean;
  order: OrderRecord | undefined;
}

/**
 * Durable order state. Async so a networked backend can implement it; the
 * SQLite implementation runs every check-and-write in one IMMEDIATE transaction.
 */
export interface OrderStore {
  createOrder(input: CreateOrderInput): Promise<{ ok: true; order: OrderRecord } | { ok: false; reason: 'insufficient_inventory'; productId: string }>;
  createBookingHold(input: CreateBookingHoldInput): Promise<{ ok: true; order: OrderRecord; booking: BookingRecord } | { ok: false; reason: 'slot_unavailable' }>;
  /** Lazily expires the order if its deadline passed. */
  getOrder(orderId: string, now: number): Promise<OrderRecord | undefined>;
  /** Binds a pending order to the fiat rail. Fails if already bound to crypto. */
  bindFiat(orderId: string, input: { email: string; expiresAt: number; now: number }): Promise<OrderRecord | undefined>;
  attachStripeSession(orderId: string, sessionId: string, url: string, now: number): Promise<void>;
  /** Binds a pending order to the crypto rail with a quote. Fails if already bound. */
  bindCrypto(orderId: string, crypto: CryptoPaymentInfo, now: number): Promise<OrderRecord | undefined>;
  markPaid(input: MarkPaidInput): Promise<MarkPaidResult>;
  /** Returns true the first time an event id is seen. */
  recordWebhookEvent(provider: string, eventId: string, now: number): Promise<boolean>;
  transition(orderId: string, to: OrderStatus, now: number): Promise<boolean>;
  /** Held (unexpired, unpaid) and confirmed bookings overlapping [fromMs, toMs). */
  listActiveBookings(storeId: string, fromMs: number, toMs: number, now: number): Promise<BookingRecord[]>;
  getBookingsForOrder(orderId: string): Promise<BookingRecord[]>;
}

export function newOrderId(): string {
  return `ord_${randomBytes(16).toString('hex')}`;
}

function newBookingId(): string {
  return `bkg_${randomBytes(16).toString('hex')}`;
}

interface OrderRow {
  order_id: string;
  store_id: string;
  status: string;
  rail: string | null;
  email: string | null;
  currency: string;
  total_cents: number;
  created_at: number;
  updated_at: number;
  expires_at: number;
  paid_at: number | null;
  payment_ref: string | null;
  stripe_session_id: string | null;
  stripe_checkout_url: string | null;
  crypto_json: string | null;
}

interface LineRow {
  product_id: string;
  kind: string;
  title: string;
  qty: number;
  unit_cents: number;
  line_cents: number;
}

interface BookingRow {
  booking_id: string;
  order_id: string;
  store_id: string;
  service_id: string;
  start_ms: number;
  end_ms: number;
  status: string;
  email: string;
  hold_expires_at: number;
  created_at: number;
}

const SCHEMA_VERSION = 1;
const SCHEMA_COMPONENT = 'commerce';

const MIGRATION_1 = `
CREATE TABLE IF NOT EXISTS commerce_orders (
  order_id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  status TEXT NOT NULL,
  rail TEXT,
  email TEXT,
  currency TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  paid_at INTEGER,
  payment_ref TEXT,
  stripe_session_id TEXT,
  stripe_checkout_url TEXT,
  crypto_json TEXT
);
CREATE INDEX IF NOT EXISTS commerce_orders_store ON commerce_orders(store_id, status);
CREATE TABLE IF NOT EXISTS commerce_order_lines (
  order_id TEXT NOT NULL REFERENCES commerce_orders(order_id),
  line_no INTEGER NOT NULL,
  product_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  qty INTEGER NOT NULL,
  unit_cents INTEGER NOT NULL,
  line_cents INTEGER NOT NULL,
  PRIMARY KEY (order_id, line_no)
);
CREATE INDEX IF NOT EXISTS commerce_order_lines_product ON commerce_order_lines(product_id);
CREATE TABLE IF NOT EXISTS commerce_bookings (
  booking_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES commerce_orders(order_id),
  store_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  status TEXT NOT NULL,
  email TEXT NOT NULL,
  hold_expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS commerce_bookings_store ON commerce_bookings(store_id, start_ms);
CREATE TABLE IF NOT EXISTS commerce_processed_webhook_events (
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  processed_at INTEGER NOT NULL,
  PRIMARY KEY (provider, event_id)
);
CREATE TABLE IF NOT EXISTS commerce_crypto_payments (
  tx_hash TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE
);
`;

/**
 * bun:sqlite order store. Tables are prefixed `commerce_` so it can share the
 * platform database file (YOURWEI_DB_PATH) with domains and published sites.
 */
export class SqliteOrderStore implements OrderStore {
  private readonly db: Database;

  constructor(path: string, opts: { busyTimeoutMs?: number } = {}) {
    if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(opts.busyTimeoutMs ?? 5000))}`);
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.immediate(() => {
      // SqliteDomainStore owns PRAGMA user_version on the shared YOURWEI_DB_PATH file,
      // so each component records its version in yourwei_schema_versions instead.
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS yourwei_schema_versions (component TEXT PRIMARY KEY NOT NULL, version INTEGER NOT NULL) WITHOUT ROWID'
      );
      const row = this.db.query('SELECT version FROM yourwei_schema_versions WHERE component = ?').get(SCHEMA_COMPONENT) as { version: number } | null;
      const current = row?.version ?? 0;
      if (current > SCHEMA_VERSION) throw new Error(`commerce schema version ${current} is newer than this build (${SCHEMA_VERSION})`);
      if (current < 1) this.db.exec(MIGRATION_1);
      if (current < SCHEMA_VERSION) {
        this.db
          .query('INSERT INTO yourwei_schema_versions (component, version) VALUES (?, ?) ON CONFLICT (component) DO UPDATE SET version = excluded.version')
          .run(SCHEMA_COMPONENT, SCHEMA_VERSION);
      }
    });
  }

  /**
   * BEGIN IMMEDIATE ... COMMIT by hand. bun:sqlite's db.transaction() helper
   * keeps prepared BEGIN/COMMIT statements alive past close(), which leaves the
   * file locked on Windows (EBUSY on delete/backup rotation). A nested call
   * joins the outer transaction.
   */
  private immediate<T>(fn: () => T): T {
    if (this.db.inTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      if (this.db.inTransaction) this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ---- reads -------------------------------------------------------------

  private loadOrder(orderId: string): OrderRecord | undefined {
    const row = this.db.query('SELECT * FROM commerce_orders WHERE order_id = ?').get(orderId) as OrderRow | null;
    if (!row) return undefined;
    const lines = this.db
      .query('SELECT product_id, kind, title, qty, unit_cents, line_cents FROM commerce_order_lines WHERE order_id = ? ORDER BY line_no')
      .all(orderId) as LineRow[];
    return {
      orderId: row.order_id,
      storeId: row.store_id,
      status: row.status as OrderStatus,
      rail: (row.rail as PaymentRail | null) ?? null,
      email: row.email,
      currency: 'USD',
      totalCents: row.total_cents,
      lines: lines.map((l) => ({
        productId: l.product_id,
        kind: l.kind as OrderLine['kind'],
        title: l.title,
        qty: l.qty,
        unitCents: l.unit_cents,
        lineCents: l.line_cents,
      })),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt: row.expires_at,
      paidAt: row.paid_at,
      paymentRef: row.payment_ref,
      stripeSessionId: row.stripe_session_id,
      stripeCheckoutUrl: row.stripe_checkout_url,
      crypto: row.crypto_json ? (JSON.parse(row.crypto_json) as CryptoPaymentInfo) : null,
    };
  }

  private expireIfDue(orderId: string, now: number): void {
    this.db
      .query("UPDATE commerce_orders SET status = 'expired', updated_at = ? WHERE order_id = ? AND status = 'pending_payment' AND expires_at <= ?")
      .run(now, orderId, now);
  }

  private reservedQty(storeId: string, productId: string, now: number): number {
    const row = this.db
      .query(
        `SELECT COALESCE(SUM(l.qty), 0) AS n FROM commerce_order_lines l
         JOIN commerce_orders o ON o.order_id = l.order_id
         WHERE o.store_id = ? AND l.product_id = ? AND l.kind = 'product'
           AND (o.status = 'paid' OR (o.status = 'pending_payment' AND o.expires_at > ?))`
      )
      .get(storeId, productId, now) as { n: number };
    return row.n;
  }

  private activeBookings(storeId: string, fromMs: number, toMs: number, now: number): BookingRow[] {
    return this.db
      .query(
        `SELECT b.* FROM commerce_bookings b JOIN commerce_orders o ON o.order_id = b.order_id
         WHERE b.store_id = ? AND b.start_ms < ? AND b.end_ms > ?
           AND (b.status = 'confirmed'
                OR (b.status = 'held' AND b.hold_expires_at > ? AND o.status = 'pending_payment'))
         ORDER BY b.start_ms`
      )
      .all(storeId, toMs, fromMs, now) as BookingRow[];
  }

  private insertOrder(input: { storeId: string; lines: OrderLine[]; totalCents: number; expiresAt: number; email: string | null; now: number }): string {
    const orderId = newOrderId();
    this.db
      .query(
        `INSERT INTO commerce_orders (order_id, store_id, status, rail, email, currency, total_cents, created_at, updated_at, expires_at)
         VALUES (?, ?, 'pending_payment', NULL, ?, 'USD', ?, ?, ?, ?)`
      )
      .run(orderId, input.storeId, input.email, input.totalCents, input.now, input.now, input.expiresAt);
    const ins = this.db.query(
      'INSERT INTO commerce_order_lines (order_id, line_no, product_id, kind, title, qty, unit_cents, line_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    input.lines.forEach((l, i) => ins.run(orderId, i, l.productId, l.kind, l.title, l.qty, l.unitCents, l.lineCents));
    return orderId;
  }

  // ---- OrderStore ---------------------------------------------------------

  async createOrder(input: CreateOrderInput): Promise<{ ok: true; order: OrderRecord } | { ok: false; reason: 'insufficient_inventory'; productId: string }> {
    const res = this.immediate(() => {
      for (const line of input.lines) {
        const stock = input.inventory[line.productId];
        if (line.kind !== 'product' || stock === undefined) continue;
        if (this.reservedQty(input.storeId, line.productId, input.now) + line.qty > stock) {
          return { ok: false as const, reason: 'insufficient_inventory' as const, productId: line.productId };
        }
      }
      const orderId = this.insertOrder({ ...input, email: input.email ?? null });
      return { ok: true as const, orderId };
    });
    if (!res.ok) return res;
    return { ok: true, order: this.loadOrder(res.orderId)! };
  }

  async createBookingHold(input: CreateBookingHoldInput): Promise<{ ok: true; order: OrderRecord; booking: BookingRecord } | { ok: false; reason: 'slot_unavailable' }> {
    const res = this.immediate(() => {
      const pad = input.bufferMinutes * 60_000;
      const existing = this.activeBookings(input.storeId, input.startMs - pad - 86_400_000, input.endMs + pad + 86_400_000, input.now);
      const cal = new ServiceBookingCalendar();
      for (const b of existing) cal.bookSlot(b.start_ms, b.end_ms, b.booking_id, 0);
      if (!cal.isSlotAvailable(input.startMs, input.endMs, input.bufferMinutes)) return null;
      const orderId = this.insertOrder({
        storeId: input.storeId,
        lines: [input.line],
        totalCents: input.line.lineCents,
        expiresAt: input.holdExpiresAt,
        email: input.email,
        now: input.now,
      });
      const bookingId = newBookingId();
      this.db
        .query(
          `INSERT INTO commerce_bookings (booking_id, order_id, store_id, service_id, start_ms, end_ms, status, email, hold_expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'held', ?, ?, ?)`
        )
        .run(bookingId, orderId, input.storeId, input.serviceId, input.startMs, input.endMs, input.email, input.holdExpiresAt, input.now);
      return { orderId, bookingId };
    });
    if (!res) return { ok: false, reason: 'slot_unavailable' };
    const booking = this.db.query('SELECT * FROM commerce_bookings WHERE booking_id = ?').get(res.bookingId) as BookingRow;
    return { ok: true, order: this.loadOrder(res.orderId)!, booking: toBooking(booking) };
  }

  async getOrder(orderId: string, now: number): Promise<OrderRecord | undefined> {
    this.expireIfDue(orderId, now);
    return this.loadOrder(orderId);
  }

  async bindFiat(orderId: string, input: { email: string; expiresAt: number; now: number }): Promise<OrderRecord | undefined> {
    const ok = this.immediate(() => {
      this.expireIfDue(orderId, input.now);
      const r = this.db
        .query(
          `UPDATE commerce_orders SET rail = 'fiat', email = ?, expires_at = MAX(expires_at, ?), updated_at = ?
           WHERE order_id = ? AND status = 'pending_payment' AND (rail IS NULL OR rail = 'fiat')`
        )
        .run(input.email, input.expiresAt, input.now, orderId);
      if (r.changes === 1) {
        this.db
          .query("UPDATE commerce_bookings SET hold_expires_at = MAX(hold_expires_at, ?) WHERE order_id = ? AND status = 'held'")
          .run(input.expiresAt, orderId);
      }
      return r.changes === 1;
    });
    return ok ? this.loadOrder(orderId) : undefined;
  }

  async attachStripeSession(orderId: string, sessionId: string, url: string, now: number): Promise<void> {
    this.db
      .query('UPDATE commerce_orders SET stripe_session_id = ?, stripe_checkout_url = ?, updated_at = ? WHERE order_id = ?')
      .run(sessionId, url, now, orderId);
  }

  async bindCrypto(orderId: string, crypto: CryptoPaymentInfo, now: number): Promise<OrderRecord | undefined> {
    const ok = this.immediate(() => {
      this.expireIfDue(orderId, now);
      const r = this.db
        .query(
          `UPDATE commerce_orders SET rail = 'crypto', crypto_json = ?, expires_at = ?, updated_at = ?
           WHERE order_id = ? AND status = 'pending_payment' AND rail IS NULL`
        )
        .run(JSON.stringify(crypto), crypto.quoteExpiresAt, now, orderId);
      if (r.changes === 1) {
        this.db
          .query("UPDATE commerce_bookings SET hold_expires_at = MAX(hold_expires_at, ?) WHERE order_id = ? AND status = 'held'")
          .run(crypto.quoteExpiresAt, orderId);
      }
      return r.changes === 1;
    });
    return ok ? this.loadOrder(orderId) : undefined;
  }

  async markPaid(input: MarkPaidInput): Promise<MarkPaidResult> {
    const res = this.immediate(() => {
      if (input.webhookEvent) {
        const ins = this.db
          .query('INSERT OR IGNORE INTO commerce_processed_webhook_events (provider, event_id, processed_at) VALUES (?, ?, ?)')
          .run(input.webhookEvent.provider, input.webhookEvent.eventId, input.now);
        if (ins.changes === 0) return { changed: false, duplicate: true };
      }
      if (input.txHash) {
        const ins = this.db
          .query('INSERT OR IGNORE INTO commerce_crypto_payments (tx_hash, order_id) VALUES (?, ?)')
          .run(input.txHash.toLowerCase(), input.orderId);
        if (ins.changes === 0) return { changed: false, duplicate: false };
      }
      this.expireIfDue(input.orderId, input.now);
      const from = input.allowFromExpired ? "('pending_payment','expired')" : "('pending_payment')";
      const upd = this.db
        .query(
          `UPDATE commerce_orders SET status = 'paid', paid_at = ?, payment_ref = ?, rail = ?, updated_at = ?
           WHERE order_id = ? AND status IN ${from} AND (rail IS NULL OR rail = ?)`
        )
        .run(input.now, input.reference, input.rail, input.now, input.orderId, input.rail);
      if (upd.changes !== 1) {
        // Undo the tx-hash claim so the same tx can be re-checked against a still-pending order later.
        if (input.txHash) this.db.query('DELETE FROM commerce_crypto_payments WHERE tx_hash = ? AND order_id = ?').run(input.txHash.toLowerCase(), input.orderId);
        return { changed: false, duplicate: false };
      }
      // Confirm the order's bookings, unless a lapsed hold's slot was taken meanwhile.
      const mine = this.db.query("SELECT * FROM commerce_bookings WHERE order_id = ? AND status IN ('held','released')").all(input.orderId) as BookingRow[];
      for (const b of mine) {
        const clash = this.activeBookings(b.store_id, b.start_ms, b.end_ms, input.now).some((o) => o.booking_id !== b.booking_id && o.order_id !== b.order_id);
        this.db.query('UPDATE commerce_bookings SET status = ? WHERE booking_id = ?').run(clash ? 'conflict' : 'confirmed', b.booking_id);
      }
      return { changed: true, duplicate: false };
    });
    return { ...res, order: this.loadOrder(input.orderId) };
  }

  async recordWebhookEvent(provider: string, eventId: string, now: number): Promise<boolean> {
    const r = this.db
      .query('INSERT OR IGNORE INTO commerce_processed_webhook_events (provider, event_id, processed_at) VALUES (?, ?, ?)')
      .run(provider, eventId, now);
    return r.changes === 1;
  }

  async transition(orderId: string, to: OrderStatus, now: number): Promise<boolean> {
    return this.immediate(() => {
      this.expireIfDue(orderId, now);
      const row = this.db.query('SELECT status FROM commerce_orders WHERE order_id = ?').get(orderId) as { status: OrderStatus } | null;
      if (!row || !canTransition(row.status, to)) return false;
      if (to === 'paid') return false; // only markPaid may pay
      const r = this.db.query('UPDATE commerce_orders SET status = ?, updated_at = ? WHERE order_id = ? AND status = ?').run(to, now, orderId, row.status);
      if (r.changes === 1 && (to === 'cancelled' || to === 'expired' || to === 'refunded')) {
        this.db.query("UPDATE commerce_bookings SET status = 'released' WHERE order_id = ? AND status IN ('held','confirmed')").run(orderId);
      }
      return r.changes === 1;
    });
  }

  async listActiveBookings(storeId: string, fromMs: number, toMs: number, now: number): Promise<BookingRecord[]> {
    return this.activeBookings(storeId, fromMs, toMs, now).map(toBooking);
  }

  async getBookingsForOrder(orderId: string): Promise<BookingRecord[]> {
    return (this.db.query('SELECT * FROM commerce_bookings WHERE order_id = ? ORDER BY start_ms').all(orderId) as BookingRow[]).map(toBooking);
  }
}

function toBooking(b: BookingRow): BookingRecord {
  return {
    bookingId: b.booking_id,
    orderId: b.order_id,
    storeId: b.store_id,
    serviceId: b.service_id,
    startMs: b.start_ms,
    endMs: b.end_ms,
    status: b.status as BookingStatus,
    email: b.email,
    holdExpiresAt: b.hold_expires_at,
    createdAt: b.created_at,
  };
}

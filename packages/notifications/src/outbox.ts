import type { Database } from 'bun:sqlite';
import { immediate, migrateComponent, openSharedSqlite } from './sqlite.js';
import { TransportError, type NotificationTemplate, type OutgoingEmail, type Transport } from './types.js';

/**
 * Durable notification outbox on bun:sqlite (same file as YOURWEI_DB_PATH).
 *
 * Delivery is at-least-once:
 * - send() renders and INSERTs a row; nothing goes out inline, so a crash
 *   after the caller's state change never loses the email.
 * - drain claims due rows with a lease and bumps `attempts` before sending; a
 *   process that dies mid-send leaves a `sending` row whose lease expires and
 *   is claimed again. The idempotency key travels to the provider (Resend
 *   dedupes on it for 24h).
 * - The same idempotency key enqueued again within the dedupe window (24h) is
 *   a no-op.
 * - After `maxAttempts`, or on a non-retryable provider rejection, the row
 *   moves to `dead` (the dead-letter) and stays for an operator to inspect or
 *   requeue.
 */

export type OutboxStatus = 'pending' | 'sending' | 'sent' | 'dead';

export interface OutboxRow {
  id: number;
  idempotencyKey: string;
  template: NotificationTemplate;
  email: OutgoingEmail;
  status: OutboxStatus;
  attempts: number;
  nextAttemptAt: number;
  lastError?: string;
  createdAt: number;
  sentAt?: number;
}

export interface OutboxOptions {
  now?: () => number;
  /** Default 24h. */
  dedupeWindowMs?: number;
  /** Attempts before dead-lettering. Default 8. */
  maxAttempts?: number;
  /** Lease on a claimed row. Default 5 min. */
  leaseMs?: number;
  /** First retry delay. Default 1 min, doubling per attempt. */
  baseRetryMs?: number;
  /** Retry delay cap. Default 6h. */
  maxRetryMs?: number;
  busyTimeoutMs?: number;
}

const COMPONENT = 'notification_outbox';
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS notification_outbox (
     id               INTEGER PRIMARY KEY AUTOINCREMENT,
     idempotency_key  TEXT    NOT NULL,
     template         TEXT    NOT NULL,
     recipient        TEXT    NOT NULL,
     email            TEXT    NOT NULL CHECK (json_valid(email)),
     status           TEXT    NOT NULL CHECK (status IN ('pending', 'sending', 'sent', 'dead')),
     attempts         INTEGER NOT NULL DEFAULT 0,
     next_attempt_at  INTEGER NOT NULL,
     lease_until      INTEGER,
     last_error       TEXT,
     provider_id      TEXT,
     created_at       INTEGER NOT NULL,
     updated_at       INTEGER NOT NULL,
     sent_at          INTEGER
   );
   CREATE INDEX IF NOT EXISTS idx_outbox_key ON notification_outbox (idempotency_key, created_at);
   CREATE INDEX IF NOT EXISTS idx_outbox_due ON notification_outbox (status, next_attempt_at);`,
];

interface Row {
  id: number; idempotency_key: string; template: string; email: string; status: string; attempts: number;
  next_attempt_at: number; last_error: string | null; created_at: number; sent_at: number | null;
}

function toRow(r: Row): OutboxRow {
  const out: OutboxRow = {
    id: r.id,
    idempotencyKey: r.idempotency_key,
    template: r.template as NotificationTemplate,
    email: JSON.parse(r.email) as OutgoingEmail,
    status: r.status as OutboxStatus,
    attempts: r.attempts,
    nextAttemptAt: r.next_attempt_at,
    createdAt: r.created_at,
  };
  if (r.last_error !== null) out.lastError = r.last_error;
  if (r.sent_at !== null) out.sentAt = r.sent_at;
  return out;
}

const COLS = 'id, idempotency_key, template, email, status, attempts, next_attempt_at, last_error, created_at, sent_at';

export class SqliteOutbox {
  readonly db: Database;
  readonly maxAttempts: number;
  private readonly now: () => number;
  private readonly dedupeWindowMs: number;
  private readonly leaseMs: number;
  private readonly baseRetryMs: number;
  private readonly maxRetryMs: number;
  private closed = false;

  constructor(path: string, opts: OutboxOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.dedupeWindowMs = opts.dedupeWindowMs ?? 24 * 60 * 60 * 1000;
    this.maxAttempts = Math.max(1, opts.maxAttempts ?? 8);
    this.leaseMs = opts.leaseMs ?? 5 * 60 * 1000;
    this.baseRetryMs = opts.baseRetryMs ?? 60_000;
    this.maxRetryMs = opts.maxRetryMs ?? 6 * 60 * 60 * 1000;
    this.db = openSharedSqlite(path, opts.busyTimeoutMs);
    try {
      migrateComponent(this.db, COMPONENT, MIGRATIONS);
    } catch (e) {
      this.db.close();
      throw e;
    }
  }

  /** Inserts unless the same key was enqueued within the dedupe window. */
  enqueue(key: string, template: NotificationTemplate, email: OutgoingEmail): { id: number; deduped: boolean } {
    const now = this.now();
    return immediate(this.db, () => {
      const prior = this.db.query(
        'SELECT id FROM notification_outbox WHERE idempotency_key = $k AND created_at > $since ORDER BY created_at DESC LIMIT 1',
      ).get({ k: key, since: now - this.dedupeWindowMs }) as { id: number } | null;
      if (prior) return { id: prior.id, deduped: true };
      const r = this.db.query(
        `INSERT INTO notification_outbox (idempotency_key, template, recipient, email, status, attempts, next_attempt_at, created_at, updated_at)
         VALUES ($k, $t, $to, $email, 'pending', 0, $now, $now, $now)`,
      ).run({ k: key, t: template, to: email.to, email: JSON.stringify(email), now });
      return { id: Number(r.lastInsertRowid), deduped: false };
    });
  }

  /** Claims up to `limit` due rows (pending, or sending with an expired lease) and counts the attempt. */
  claim(limit = 50): OutboxRow[] {
    const now = this.now();
    return immediate(this.db, () => {
      const rows = this.db.query(
        `SELECT ${COLS} FROM notification_outbox
         WHERE (status = 'pending' AND next_attempt_at <= $now)
            OR (status = 'sending' AND lease_until <= $now)
         ORDER BY next_attempt_at, id LIMIT $limit`,
      ).all({ now, limit }) as Row[];
      const mark = this.db.query(
        `UPDATE notification_outbox SET status = 'sending', attempts = attempts + 1, lease_until = $lease, updated_at = $now WHERE id = $id`,
      );
      for (const r of rows) {
        mark.run({ id: r.id, lease: now + this.leaseMs, now });
        r.status = 'sending';
        r.attempts += 1;
      }
      return rows.map(toRow);
    });
  }

  markSent(id: number, providerId?: string): void {
    const now = this.now();
    this.db.query(
      `UPDATE notification_outbox SET status = 'sent', sent_at = $now, lease_until = NULL, last_error = NULL, provider_id = $pid, updated_at = $now WHERE id = $id`,
    ).run({ id, now, pid: providerId ?? null });
  }

  /** Reschedules with exponential backoff, or dead-letters. Returns the new status. */
  markFailed(id: number, attempts: number, error: string, retryable: boolean): 'pending' | 'dead' {
    const now = this.now();
    const dead = !retryable || attempts >= this.maxAttempts;
    const delay = Math.min(this.maxRetryMs, this.baseRetryMs * 2 ** Math.max(0, attempts - 1));
    this.db.query(
      `UPDATE notification_outbox SET status = $status, next_attempt_at = $next, lease_until = NULL, last_error = $err, updated_at = $now WHERE id = $id`,
    ).run({ id, status: dead ? 'dead' : 'pending', next: dead ? now : now + delay, err: error.slice(0, 2000), now });
    return dead ? 'dead' : 'pending';
  }

  get(id: number): OutboxRow | undefined {
    const r = this.db.query(`SELECT ${COLS} FROM notification_outbox WHERE id = $id`).get({ id }) as Row | null;
    return r ? toRow(r) : undefined;
  }

  list(status?: OutboxStatus, limit = 100): OutboxRow[] {
    const rows = status
      ? this.db.query(`SELECT ${COLS} FROM notification_outbox WHERE status = $s ORDER BY id LIMIT $limit`).all({ s: status, limit })
      : this.db.query(`SELECT ${COLS} FROM notification_outbox ORDER BY id LIMIT $limit`).all({ limit });
    return (rows as Row[]).map(toRow);
  }

  counts(): Record<OutboxStatus, number> {
    const out: Record<OutboxStatus, number> = { pending: 0, sending: 0, sent: 0, dead: 0 };
    for (const r of this.db.query('SELECT status, COUNT(*) AS n FROM notification_outbox GROUP BY status').all() as Array<{ status: OutboxStatus; n: number }>) {
      out[r.status] = r.n;
    }
    return out;
  }

  /** Moves a dead-lettered row back to pending with a fresh attempt budget (operator action). */
  requeueDead(id: number): boolean {
    const now = this.now();
    const r = this.db.query(
      `UPDATE notification_outbox SET status = 'pending', attempts = 0, next_attempt_at = $now, updated_at = $now WHERE id = $id AND status = 'dead'`,
    ).run({ id, now });
    return r.changes > 0;
  }

  /** Deletes sent rows older than `olderThanMs` (default 30 days). Dead letters are kept. */
  pruneSent(olderThanMs = 30 * 24 * 60 * 60 * 1000): number {
    return this.db.query(`DELETE FROM notification_outbox WHERE status = 'sent' AND sent_at < $t`).run({ t: this.now() - olderThanMs }).changes;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

export interface DrainResult { claimed: number; sent: number; retried: number; dead: number }

export interface DrainHooks {
  onSent?(row: OutboxRow): void;
  onFailed?(row: OutboxRow, status: 'pending' | 'dead', error: string): void;
}

/** Sends every due outbox row once. Never throws for a single failed message. */
export async function drainOutbox(outbox: SqliteOutbox, transport: Transport, opts: { limit?: number } & DrainHooks = {}): Promise<DrainResult> {
  const result: DrainResult = { claimed: 0, sent: 0, retried: 0, dead: 0 };
  const rows = outbox.claim(opts.limit ?? 50);
  result.claimed = rows.length;
  for (const row of rows) {
    try {
      const out = await transport.send({ ...row.email, idempotencyKey: row.idempotencyKey });
      outbox.markSent(row.id, out.providerId);
      result.sent++;
      opts.onSent?.(row);
    } catch (e) {
      const retryable = e instanceof TransportError ? e.retryable : true;
      const msg = e instanceof Error ? e.message : String(e);
      const status = outbox.markFailed(row.id, row.attempts, msg, retryable);
      if (status === 'dead') result.dead++;
      else result.retried++;
      opts.onFailed?.(row, status, msg);
    }
  }
  return result;
}

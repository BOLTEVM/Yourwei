import type { OutboxStatus, SqliteOutbox } from '@yourwei/notifications';
import { HttpError } from './domains/http.js';

/**
 * Read-only view of `notification_outbox` for operators, plus dead-letter
 * requeue. The query never selects the `email` column, so subjects and bodies
 * are not even loaded; recipients are masked before they leave the server.
 */

export const OUTBOX_STATUSES: readonly OutboxStatus[] = ['pending', 'sending', 'sent', 'dead'];
export const MAX_OUTBOX_LIMIT = 500;

/** `alice@example.com` -> `a***@example.com`. Anything without an @ becomes `***`. */
export function maskEmail(address: string): string {
  const m = /<([^<>]+)>/.exec(address);
  const bare = (m?.[1] ?? address).trim();
  const at = bare.lastIndexOf('@');
  if (at <= 0 || at === bare.length - 1) return '***';
  const domain = bare.slice(at + 1).toLowerCase();
  return `${bare[0]}***@${domain}`;
}

const EMAIL_RE = /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+/g;

/** Masks every email-shaped substring (provider errors often quote the recipient) and caps the length. */
export function maskEmailsIn(text: string, max = 500): string {
  const masked = text.replace(EMAIL_RE, (e) => maskEmail(e));
  return masked.length > max ? `${masked.slice(0, max)}…` : masked;
}

export interface OutboxListRow {
  id: number;
  template: string;
  recipient: string;
  status: OutboxStatus;
  attempts: number;
  nextAttemptAt: number;
  createdAt: number;
  sentAt: number | null;
  lastError: string | null;
}

export interface OutboxListing {
  status: OutboxStatus | 'all';
  counts: Record<OutboxStatus, number>;
  maxAttempts: number;
  rows: OutboxListRow[];
}

interface RawRow {
  id: number;
  template: string;
  recipient: string;
  status: string;
  attempts: number;
  next_attempt_at: number;
  created_at: number;
  sent_at: number | null;
  last_error: string | null;
}

export function parseStatusFilter(raw: string | null): OutboxStatus | 'all' {
  if (raw === null || raw === '' || raw === 'all') return 'all';
  if ((OUTBOX_STATUSES as readonly string[]).includes(raw)) return raw as OutboxStatus;
  throw new HttpError(400, `status must be one of all, ${OUTBOX_STATUSES.join(', ')}`);
}

export function parseLimit(raw: string | null, fallback = 100): number {
  if (raw === null || raw === '') return fallback;
  if (!/^\d{1,4}$/.test(raw)) throw new HttpError(400, 'limit must be a positive integer');
  const n = Number(raw);
  if (n < 1) throw new HttpError(400, 'limit must be a positive integer');
  return Math.min(n, MAX_OUTBOX_LIMIT);
}

/** Newest first. Never reads the `email` (rendered body) column. */
export function listOutbox(outbox: SqliteOutbox, status: OutboxStatus | 'all', limit: number): OutboxListing {
  const cols = 'id, template, recipient, status, attempts, next_attempt_at, created_at, sent_at, last_error';
  const raw = (
    status === 'all'
      ? outbox.db.query(`SELECT ${cols} FROM notification_outbox ORDER BY id DESC LIMIT $limit`).all({ limit })
      : outbox.db.query(`SELECT ${cols} FROM notification_outbox WHERE status = $s ORDER BY id DESC LIMIT $limit`).all({ s: status, limit })
  ) as RawRow[];
  return {
    status,
    counts: outbox.counts(),
    maxAttempts: outbox.maxAttempts,
    rows: raw.map((r) => ({
      id: r.id,
      template: r.template,
      recipient: maskEmail(r.recipient),
      status: r.status as OutboxStatus,
      attempts: r.attempts,
      nextAttemptAt: r.next_attempt_at,
      createdAt: r.created_at,
      sentAt: r.sent_at,
      lastError: r.last_error === null ? null : maskEmailsIn(r.last_error),
    })),
  };
}

export function parseOutboxId(raw: string | undefined): number {
  if (raw === undefined || !/^[1-9]\d{0,15}$/.test(raw)) throw new HttpError(400, 'Invalid notification id');
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) throw new HttpError(400, 'Invalid notification id');
  return n;
}

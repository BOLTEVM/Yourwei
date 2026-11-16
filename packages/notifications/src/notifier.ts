import { createHash } from 'node:crypto';
import { drainOutbox, SqliteOutbox, type DrainHooks, type DrainResult, type OutboxOptions } from './outbox.js';
import { renderNotification } from './templates.js';
import { TemplateDataError, type NotificationRequest, type Notifier, type Transport } from './types.js';

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export function isValidEmail(s: string): boolean {
  return s.length <= 254 && EMAIL_RE.test(s);
}

/** Canonical JSON (sorted keys) so equal data gives an equal default key. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

export function defaultIdempotencyKey(n: NotificationRequest): string {
  const h = createHash('sha256').update(`${n.template}\n${n.to.toLowerCase()}\n${canonical(n.data)}`).digest('hex');
  return `${n.template}:${h.slice(0, 32)}`;
}

export interface NotifierOptions extends OutboxOptions, DrainHooks {
  transport: Transport;
  /** SQLite file for the outbox (normally YOURWEI_DB_PATH). Ignored when `outbox` is given. */
  outboxPath?: string;
  outbox?: SqliteOutbox;
  /** From address, e.g. 'Yourwei <notifications@yourwei.store>'. Default env NOTIFY_FROM. */
  from?: string;
  replyTo?: string;
  env?: Record<string, string | undefined>;
}

export interface SendOptions extends NotificationRequest {
  /**
   * Dedupe key. The same key within 24h is sent once. Default: a hash of
   * template + recipient + data, so an identical notification is not repeated.
   */
  idempotencyKey?: string;
}

export interface NotifierService extends Notifier {
  /** Validates + renders now (throws TemplateDataError), then enqueues durably. */
  send(n: SendOptions): Promise<void>;
  /** Like send, but says whether the key was a duplicate. */
  enqueue(n: SendOptions): Promise<{ id: number; deduped: boolean }>;
  drainOutbox(limit?: number): Promise<DrainResult>;
  readonly outbox: SqliteOutbox;
  close(): void;
}

export function createNotifier(opts: NotifierOptions): NotifierService {
  const env = opts.env ?? process.env;
  const from = (opts.from ?? env.NOTIFY_FROM ?? '').trim();
  if (!from || /[\r\n]/.test(from)) throw new Error('createNotifier needs a from address (set NOTIFY_FROM)');
  const ownsOutbox = !opts.outbox;
  const outbox = opts.outbox ?? new SqliteOutbox(opts.outboxPath ?? env.YOURWEI_DB_PATH ?? './data/yourwei.db', opts);

  const enqueue = async (n: SendOptions) => {
    if (typeof n.to !== 'string' || !isValidEmail(n.to.trim())) throw new TemplateDataError('Recipient is not a valid email address');
    const to = n.to.trim();
    const rendered = renderNotification(n.template, n.data);
    const key = (n.idempotencyKey ?? defaultIdempotencyKey({ ...n, to })).slice(0, 256);
    return outbox.enqueue(key, n.template, {
      ...rendered, from, to, idempotencyKey: key, ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
    });
  };

  return {
    outbox,
    enqueue,
    async send(n) { await enqueue(n); },
    drainOutbox: (limit?: number) => drainOutbox(outbox, opts.transport, {
      ...(limit !== undefined ? { limit } : {}),
      ...(opts.onSent ? { onSent: opts.onSent } : {}),
      ...(opts.onFailed ? { onFailed: opts.onFailed } : {}),
    }),
    close() { if (ownsOutbox) outbox.close(); },
  };
}

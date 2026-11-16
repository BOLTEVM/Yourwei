import { TransportError, type OutgoingEmail, type Transport } from './types.js';

/**
 * Email transports over plain fetch (no SDKs).
 *
 * Retry rule (inline, inside one send): only HTTP 429 and 5xx are retried, with
 * exponential backoff (base * 2^attempt, honouring Retry-After up to the cap).
 * Every other failure is returned at once: 4xx as non-retryable (dead-letter),
 * network errors and timeouts as retryable so the outbox tries again later.
 *
 * SmtpTransport is out of scope: Bun has no built-in SMTP client and the brief
 * forbids new dependencies. Use Resend or Postmark (both speak HTTPS).
 */

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface HttpTransportOptions {
  /** API key / server token. Default: read from env. */
  apiKey?: string;
  env?: Record<string, string | undefined>;
  fetch?: FetchLike;
  /** Per-attempt timeout. Default 10s. */
  timeoutMs?: number;
  /** Retries after the first attempt, for 429/5xx only. Default 3. */
  maxRetries?: number;
  /** First backoff. Default 500ms. */
  baseDelayMs?: number;
  /** Upper bound for any single wait. Default 30s. */
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Override the API base URL (tests, regional endpoints). */
  baseUrl?: string;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

function retryAfterMs(res: Response): number | undefined {
  const h = res.headers.get('retry-after');
  if (!h) return undefined;
  const secs = Number(h);
  if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
  const at = Date.parse(h);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

async function readError(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 500);
  } catch {
    return '';
  }
}

/** POST JSON with timeout and 429/5xx-only exponential backoff. Returns the parsed success body. */
export async function postJsonWithRetry(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  opts: HttpTransportOptions,
  label: string,
): Promise<unknown> {
  const doFetch: FetchLike = opts.fetch ?? ((i, init) => fetch(i, init));
  const sleep = opts.sleep ?? defaultSleep;
  const maxRetries = Math.max(0, opts.maxRetries ?? 3);
  const base = Math.max(0, opts.baseDelayMs ?? 500);
  const cap = Math.max(base, opts.maxDelayMs ?? 30_000);
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const payload = JSON.stringify(body);

  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
        body: payload,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      throw new TransportError(`${label} request failed: ${msg}`, true);
    }
    if (res.ok) {
      try {
        return await res.json();
      } catch {
        return {};
      }
    }
    const detail = await readError(res);
    if (!isRetryableStatus(res.status)) {
      throw new TransportError(`${label} rejected the message (HTTP ${res.status}): ${detail}`, false, res.status);
    }
    if (attempt >= maxRetries) {
      throw new TransportError(`${label} still failing after ${attempt + 1} attempts (HTTP ${res.status}): ${detail}`, true, res.status);
    }
    const backoff = base * 2 ** attempt;
    await sleep(Math.min(cap, Math.max(backoff, retryAfterMs(res) ?? 0)));
  }
}

function requireKey(name: string, explicit: string | undefined, env: Record<string, string | undefined>, envVar: string): string {
  const key = explicit ?? env[envVar];
  if (!key || !key.trim()) throw new Error(`${name} needs an API key (set ${envVar})`);
  return key.trim();
}

/** Resend: POST https://api.resend.com/emails. Sends Idempotency-Key, which Resend dedupes for 24h. */
export class ResendTransport implements Transport {
  readonly name = 'resend';
  private readonly key: string;
  private readonly url: string;
  constructor(private readonly opts: HttpTransportOptions = {}) {
    this.key = requireKey('ResendTransport', opts.apiKey, opts.env ?? process.env, 'RESEND_API_KEY');
    this.url = `${opts.baseUrl ?? 'https://api.resend.com'}/emails`;
  }
  async send(e: OutgoingEmail): Promise<{ providerId?: string }> {
    const body: Record<string, unknown> = { from: e.from, to: [e.to], subject: e.subject, html: e.html, text: e.text };
    if (e.replyTo) body.reply_to = e.replyTo;
    const out = (await postJsonWithRetry(
      this.url,
      { authorization: `Bearer ${this.key}`, 'idempotency-key': e.idempotencyKey.slice(0, 256) },
      body,
      this.opts,
      'Resend',
    )) as { id?: unknown };
    return typeof out.id === 'string' ? { providerId: out.id } : {};
  }
}

/**
 * Postmark: POST https://api.postmarkapp.com/email with X-Postmark-Server-Token.
 * Postmark has no idempotency header; the key is attached as Metadata so a
 * duplicate after a crash mid-send can at least be traced.
 */
export class PostmarkTransport implements Transport {
  readonly name = 'postmark';
  private readonly key: string;
  private readonly url: string;
  constructor(private readonly opts: HttpTransportOptions & { messageStream?: string } = {}) {
    this.key = requireKey('PostmarkTransport', opts.apiKey, opts.env ?? process.env, 'POSTMARK_SERVER_TOKEN');
    this.url = `${opts.baseUrl ?? 'https://api.postmarkapp.com'}/email`;
  }
  async send(e: OutgoingEmail): Promise<{ providerId?: string }> {
    const body: Record<string, unknown> = {
      From: e.from, To: e.to, Subject: e.subject, HtmlBody: e.html, TextBody: e.text,
      MessageStream: this.opts.messageStream ?? 'outbound',
      Metadata: { idempotency_key: e.idempotencyKey.slice(0, 80) },
    };
    if (e.replyTo) body.ReplyTo = e.replyTo;
    const out = (await postJsonWithRetry(this.url, { 'x-postmark-server-token': this.key }, body, this.opts, 'Postmark')) as {
      MessageID?: unknown; ErrorCode?: unknown; Message?: unknown;
    };
    // Postmark reports some failures as 200 with a non-zero ErrorCode.
    if (typeof out.ErrorCode === 'number' && out.ErrorCode !== 0) {
      throw new TransportError(`Postmark error ${out.ErrorCode}: ${String(out.Message ?? '')}`, false, 200);
    }
    return typeof out.MessageID === 'string' ? { providerId: out.MessageID } : {};
  }
}

/** Development transport: prints the email as one JSON line. Never use in production. */
export class ConsoleTransport implements Transport {
  readonly name = 'console';
  readonly sent: OutgoingEmail[] = [];
  constructor(private readonly sink: (line: string) => void = (l) => process.stdout.write(`${l}\n`), private readonly keep = false) {}
  async send(e: OutgoingEmail): Promise<{ providerId?: string }> {
    if (this.keep) this.sent.push(e);
    this.sink(JSON.stringify({ transport: 'console', to: e.to, from: e.from, subject: e.subject, idempotencyKey: e.idempotencyKey, text: e.text }));
    return {};
  }
}

/**
 * NOTIFY_TRANSPORT = console | resend | postmark (default console).
 * 'smtp' is refused: SmtpTransport is out of scope (no SMTP client without a new dependency).
 */
export function transportFromEnv(env: Record<string, string | undefined> = process.env): Transport {
  const kind = (env.NOTIFY_TRANSPORT ?? 'console').trim().toLowerCase();
  switch (kind) {
    case 'console': return new ConsoleTransport();
    case 'resend': return new ResendTransport({ env });
    case 'postmark': return new PostmarkTransport({ env, ...(env.POSTMARK_MESSAGE_STREAM ? { messageStream: env.POSTMARK_MESSAGE_STREAM } : {}) });
    case 'smtp': throw new Error('SMTP transport is not implemented; use NOTIFY_TRANSPORT=resend or postmark');
    default: throw new Error(`Unknown NOTIFY_TRANSPORT '${kind}' (console | resend | postmark)`);
  }
}

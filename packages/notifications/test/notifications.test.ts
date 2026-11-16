import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ConsoleTransport,
  NOTIFICATION_TEMPLATES,
  PostmarkTransport,
  ResendTransport,
  TemplateDataError,
  TransportError,
  createNotifier,
  formatCents,
  renderNotification,
  transportFromEnv,
  type FetchLike,
  type OutgoingEmail,
  type Transport,
} from '../src/index';

const EVIL = '<script>alert("x")</script>&\'';
const sample: Record<string, Record<string, unknown>> = {
  domain_live: { storeName: EVIL, domain: 'shop.example.com' },
  domain_broken: { storeName: EVIL, domain: 'shop.example.com', reason: `A record points at <b>1.2.3.4</b>`, dashboardUrl: 'https://app.yourwei.store/stores/s1/domains' },
  cert_renewal_failed: { storeName: EVIL, domain: 'shop.example.com', reason: '<img src=x onerror=1>', expiresAt: 1_800_000_000_000 },
  order_paid: { storeName: EVIL, storeDomain: 'shop.example.com', orderId: 'ord_1', totalCents: 123456, currency: 'USD', lines: [{ title: EVIL, qty: 2, lineCents: 123456 }], orderUrl: 'https://www.shop.example.com/orders/ord_1' },
  booking_confirmed: { storeName: EVIL, storeDomain: 'shop.example.com', bookingId: 'bk_1', serviceTitle: EVIL, start: Date.UTC(2026, 11, 1, 15, 0), timezone: 'America/New_York', durationMinutes: 45 },
};

describe('templates', () => {
  it('render every contract template with subject, text and html, escaping every value', () => {
    for (const t of NOTIFICATION_TEMPLATES) {
      const r = renderNotification(t, sample[t]);
      expect(r.subject.length).toBeGreaterThan(0);
      expect(r.text.length).toBeGreaterThan(0);
      expect(r.html).toContain('<!doctype html>');
      expect(r.html).not.toContain('<script>');
      expect(r.html).not.toContain('<img');
      expect(r.html).not.toContain('<b>1.2.3.4');
      expect(r.html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;');
    }
  });

  it('strips CR/LF from subjects', () => {
    const r = renderNotification('order_paid', { ...sample.order_paid, orderId: 'a\r\nBcc: victim@x.com' });
    expect(r.subject).not.toMatch(/[\r\n]/);
  });

  it('formats money from integer cents and dates in the service timezone', () => {
    expect(formatCents(123456)).toBe('1,234.56');
    expect(formatCents(5)).toBe('0.05');
    expect(renderNotification('order_paid', sample.order_paid).text).toContain('Total: $1,234.56 USD');
    expect(renderNotification('booking_confirmed', sample.booking_confirmed).text).toContain('10:00');
    expect(() => renderNotification('order_paid', { ...sample.order_paid, totalCents: 1.5 })).toThrow(TemplateDataError);
  });

  it('only links to https on the store domain or yourwei.store', () => {
    expect(renderNotification('domain_live', sample.domain_live).html).toContain('href="https://shop.example.com/"');
    expect(renderNotification('domain_broken', sample.domain_broken).text).toContain('https://app.yourwei.store/stores/s1/domains');
    for (const bad of ['http://shop.example.com/x', 'https://evil.com/', 'https://shop.example.com.evil.com/', 'javascript:alert(1)',
      'https://user:pw@shop.example.com/', 'https://shop.example.com:8443/', 'https://yourwei.store.evil.com/']) {
      expect(() => renderNotification('order_paid', { ...sample.order_paid, orderUrl: bad })).toThrow(TemplateDataError);
    }
  });

  it('rejects missing or malformed data', () => {
    expect(() => renderNotification('domain_live', { storeName: 'x' })).toThrow(TemplateDataError);
    expect(() => renderNotification('domain_live', { storeName: 'x', domain: 'not a domain' })).toThrow(TemplateDataError);
    expect(() => renderNotification('booking_confirmed', { ...sample.booking_confirmed, timezone: 'Mars/Base' })).toThrow(TemplateDataError);
  });
});

function email(over: Partial<OutgoingEmail> = {}): OutgoingEmail {
  return { from: 'Yourwei <n@yourwei.store>', to: 'm@example.com', subject: 's', text: 't', html: '<p>t</p>', idempotencyKey: 'k1', ...over };
}

function fakeFetch(statuses: Array<number | Error>, body: unknown = { id: 'prov_1' }) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const s = statuses[Math.min(calls.length - 1, statuses.length - 1)]!;
    if (s instanceof Error) throw s;
    return new Response(JSON.stringify(s < 300 ? body : { message: 'err' }), { status: s, headers: s === 429 ? { 'retry-after': '2' } : {} });
  };
  return { f, calls };
}

describe('transports', () => {
  const sleeps: number[] = [];
  const sleep = async (ms: number) => { sleeps.push(ms); };
  beforeEach(() => { sleeps.length = 0; });

  it('Resend: retries 429 and 5xx with exponential backoff (Retry-After honoured), sends auth + idempotency headers', async () => {
    const { f, calls } = fakeFetch([429, 503, 500, 200]);
    const t = new ResendTransport({ apiKey: 're_test', fetch: f, sleep, baseDelayMs: 100, maxRetries: 3 });
    expect(await t.send(email())).toEqual({ providerId: 'prov_1' });
    expect(calls).toHaveLength(4);
    expect(sleeps).toEqual([2000, 200, 400]);
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h.authorization).toBe('Bearer re_test');
    expect(h['idempotency-key']).toBe('k1');
    expect(calls[0]!.url).toBe('https://api.resend.com/emails');
    expect(JSON.parse(calls[0]!.init.body as string).to).toEqual(['m@example.com']);
  });

  it('does not retry other 4xx and marks them non-retryable', async () => {
    for (const status of [400, 401, 403, 422]) {
      const { f, calls } = fakeFetch([status]);
      const err = await new ResendTransport({ apiKey: 'k', fetch: f, sleep }).send(email()).then(() => null, (e) => e);
      expect(err).toBeInstanceOf(TransportError);
      expect(err.retryable).toBe(false);
      expect(calls).toHaveLength(1);
    }
  });

  it('gives up after maxRetries as retryable; network errors are not retried inline but stay retryable', async () => {
    const a = fakeFetch([502]);
    const e1 = await new ResendTransport({ apiKey: 'k', fetch: a.f, sleep, maxRetries: 2, baseDelayMs: 1 }).send(email()).then(() => null, (e) => e);
    expect(a.calls).toHaveLength(3);
    expect(e1.retryable).toBe(true);
    const b = fakeFetch([new Error('ECONNRESET')]);
    const e2 = await new ResendTransport({ apiKey: 'k', fetch: b.f, sleep }).send(email()).then(() => null, (e) => e);
    expect(b.calls).toHaveLength(1);
    expect(e2.retryable).toBe(true);
  });

  it('Postmark: server token header, PascalCase body, 200-with-ErrorCode is a failure', async () => {
    const ok = fakeFetch([500, 200], { MessageID: 'pm_1', ErrorCode: 0 });
    const t = new PostmarkTransport({ apiKey: 'pm', fetch: ok.f, sleep, baseDelayMs: 1 });
    expect(await t.send(email())).toEqual({ providerId: 'pm_1' });
    expect((ok.calls[0]!.init.headers as Record<string, string>)['x-postmark-server-token']).toBe('pm');
    expect(JSON.parse(ok.calls[0]!.init.body as string)).toMatchObject({ To: 'm@example.com', TextBody: 't', MessageStream: 'outbound' });
    const bad = fakeFetch([200], { ErrorCode: 406, Message: 'inactive recipient' });
    const err = await new PostmarkTransport({ apiKey: 'pm', fetch: bad.f, sleep }).send(email()).then(() => null, (e) => e);
    expect(err.retryable).toBe(false);
  });

  it('requires API keys from env and refuses smtp', () => {
    expect(() => new ResendTransport({ env: {} })).toThrow(/RESEND_API_KEY/);
    expect(() => new PostmarkTransport({ env: {} })).toThrow(/POSTMARK_SERVER_TOKEN/);
    expect(transportFromEnv({ NOTIFY_TRANSPORT: 'resend', RESEND_API_KEY: 'x' }).name).toBe('resend');
    expect(transportFromEnv({}).name).toBe('console');
    expect(() => transportFromEnv({ NOTIFY_TRANSPORT: 'smtp' })).toThrow(/not implemented/);
  });
});

describe('outbox + notifier', () => {
  let dir: string;
  const toClose: Array<{ close(): void }> = [];
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'yw-outbox-')); });
  afterEach(() => {
    for (const c of toClose.splice(0)) c.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const req = { to: 'merchant@example.com', template: 'domain_live' as const, data: { storeName: 'Shop', domain: 'shop.example.com' } };

  function make(transport: Transport, now: { t: number }, extra: Record<string, unknown> = {}) {
    const n = createNotifier({ transport, outboxPath: join(dir, 'yourwei.db'), from: 'Yourwei <n@yourwei.store>', now: () => now.t, baseRetryMs: 1000, ...extra });
    toClose.push(n);
    return n;
  }

  it('survives a restart: enqueued before the crash, sent after reopening', async () => {
    const now = { t: 1_000_000 };
    const console1 = new ConsoleTransport(() => {}, true);
    const a = make(console1, now);
    await a.send(req);
    a.close();
    const console2 = new ConsoleTransport(() => {}, true);
    const b = make(console2, now);
    expect(await b.drainOutbox()).toEqual({ claimed: 1, sent: 1, retried: 0, dead: 0 });
    expect(console2.sent).toHaveLength(1);
    expect(console2.sent[0]!.subject).toBe('shop.example.com is live');
    expect(console1.sent).toHaveLength(0);
  });

  it('a row left in sending by a crashed drainer is reclaimed after its lease', async () => {
    const now = { t: 1_000_000 };
    const t = new ConsoleTransport(() => {}, true);
    const a = make(t, now, { leaseMs: 60_000 });
    await a.send(req);
    expect(a.outbox.claim()).toHaveLength(1); // simulated crash: claimed, never marked
    expect(await a.drainOutbox()).toMatchObject({ claimed: 0 });
    now.t += 61_000;
    expect(await a.drainOutbox()).toMatchObject({ claimed: 1, sent: 1 });
    expect(t.sent[0]!.idempotencyKey).toMatch(/^domain_live:/);
  });

  it('dedupes the same idempotency key within 24h, allows it again after', async () => {
    const now = { t: 1_000_000 };
    const n = make(new ConsoleTransport(() => {}), now);
    expect((await n.enqueue({ ...req, idempotencyKey: 'k' })).deduped).toBe(false);
    expect((await n.enqueue({ ...req, idempotencyKey: 'k' })).deduped).toBe(true);
    expect((await n.enqueue(req)).deduped).toBe(false); // default key differs from 'k'
    expect((await n.enqueue({ ...req, data: { domain: 'shop.example.com', storeName: 'Shop' } })).deduped).toBe(true); // key order irrelevant
    now.t += 24 * 60 * 60 * 1000 + 1;
    expect((await n.enqueue({ ...req, idempotencyKey: 'k' })).deduped).toBe(false);
  });

  it('retries with backoff, then dead-letters after maxAttempts', async () => {
    const now = { t: 1_000_000 };
    let calls = 0;
    const failing: Transport = { name: 'f', send: async () => { calls++; throw new TransportError('503', true, 503); } };
    const n = make(failing, now, { maxAttempts: 3 });
    await n.send(req);
    expect(await n.drainOutbox()).toMatchObject({ retried: 1 });
    expect(await n.drainOutbox()).toMatchObject({ claimed: 0 }); // backoff 1s not elapsed
    now.t += 1000;
    expect(await n.drainOutbox()).toMatchObject({ retried: 1 });
    now.t += 1999;
    expect(await n.drainOutbox()).toMatchObject({ claimed: 0 }); // second backoff is 2s
    now.t += 1;
    expect(await n.drainOutbox()).toMatchObject({ dead: 1 });
    expect(calls).toBe(3);
    const [dead] = n.outbox.list('dead');
    expect(dead!.attempts).toBe(3);
    expect(dead!.lastError).toBe('503');
    expect(n.outbox.requeueDead(dead!.id)).toBe(true);
    expect(n.outbox.counts().pending).toBe(1);
  });

  it('dead-letters a non-retryable rejection immediately', async () => {
    const now = { t: 1 };
    const n = make({ name: 'f', send: async () => { throw new TransportError('422', false, 422); } }, now);
    await n.send(req);
    expect(await n.drainOutbox()).toMatchObject({ dead: 1 });
  });

  it('validates recipient and template data at send time', async () => {
    const n = make(new ConsoleTransport(() => {}), { t: 1 });
    await expect(n.send({ ...req, to: 'not-an-email' })).rejects.toBeInstanceOf(TemplateDataError);
    await expect(n.send({ ...req, to: 'a@b.com\r\nBcc: c@d.com' })).rejects.toBeInstanceOf(TemplateDataError);
    await expect(n.send({ ...req, data: {} })).rejects.toBeInstanceOf(TemplateDataError);
    expect(n.outbox.counts().pending).toBe(0);
  });

  it('shares the file with a domain-store style user_version without touching it', async () => {
    const n = make(new ConsoleTransport(() => {}), { t: 1 });
    expect((n.outbox.db.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(0);
    expect(n.outbox.db.query("SELECT version FROM yourwei_schema_versions WHERE component = 'notification_outbox'").get()).toEqual({ version: 1 });
  });
});

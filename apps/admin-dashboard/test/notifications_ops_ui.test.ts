import { afterEach, describe, expect, it } from 'bun:test';
import type { OutgoingEmail } from '@yourwei/notifications';
import {
  createOpsStatusSource,
  maskEmail,
  maskEmailsIn,
  parseOpsUrl,
  parsePrometheus,
  renderAdminPage,
} from '../src/index';
import { ORIGIN, OPERATOR, T0, TOKEN, setup } from './helpers';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
function s(opts: Parameters<typeof setup>[0] = {}) {
  const x = setup({ token: TOKEN, ...opts });
  cleanups.push(() => x.close());
  return x;
}
const email = (to: string, key: string): OutgoingEmail => ({
  from: 'Yourwei <notifications@yourwei.store>',
  to,
  subject: 'SECRET-SUBJECT order paid',
  text: 'SECRET-BODY-TEXT order 42 total',
  html: '<p>SECRET-BODY-HTML</p>',
  idempotencyKey: key,
});

describe('masking', () => {
  it('masks the local part of recipients', () => {
    expect(maskEmail('alice@example.com')).toBe('a***@example.com');
    expect(maskEmail('Bob Smith <bob.smith@Shop.Example>')).toBe('b***@shop.example');
    expect(maskEmail('x@y.io')).toBe('x***@y.io');
    expect(maskEmail('not-an-email')).toBe('***');
    expect(maskEmail('@nolocal.com')).toBe('***');
  });

  it('masks emails inside provider errors and caps length', () => {
    expect(maskEmailsIn('422 invalid recipient carol@corp.example (bounced)')).toBe('422 invalid recipient c***@corp.example (bounced)');
    expect(maskEmailsIn('x'.repeat(600)).length).toBe(501);
  });
});

describe('Notifications tab (real SQLite outbox)', () => {
  it('lists newest first with masked recipients and never exposes bodies', async () => {
    const x = s();
    const a = x.outbox.enqueue('k-a', 'order_paid', email('alice@example.com', 'k-a'));
    const b = x.outbox.enqueue('k-b', 'domain_broken', email('bob@shop.test', 'k-b'));
    x.outbox.enqueue('k-c', 'booking_confirmed', email('carol@corp.example', 'k-c'));
    const [claimedA] = x.outbox.claim(1);
    expect(claimedA!.id).toBe(a.id);
    x.outbox.markFailed(a.id, claimedA!.attempts, 'Resend 422: alice@example.com is on the suppression list', false);
    x.outbox.markSent(b.id, 'prov-1');

    const res = await x.call('GET', '/api/notifications', { token: TOKEN });
    expect(res.status).toBe(200);
    const raw = await res.text();
    for (const secret of ['SECRET-SUBJECT', 'SECRET-BODY', 'alice@', 'bob@', 'carol@', 'k-a', 'notifications@yourwei.store']) {
      expect(raw).not.toContain(secret);
    }
    const body = JSON.parse(raw);
    expect(body.counts).toEqual({ pending: 1, sending: 0, sent: 1, dead: 1 });
    expect(body.rows.map((r: any) => r.id)).toEqual([3, 2, 1]);
    const dead = body.rows.find((r: any) => r.id === a.id);
    expect(dead).toMatchObject({ template: 'order_paid', recipient: 'a***@example.com', status: 'dead', attempts: 1 });
    expect(dead.lastError).toBe('Resend 422: a***@example.com is on the suppression list');
    expect(Object.keys(dead).sort()).toEqual(['attempts', 'createdAt', 'id', 'lastError', 'nextAttemptAt', 'recipient', 'sentAt', 'status', 'template']);
  });

  it('filters by status and validates the query', async () => {
    const x = s();
    const a = x.outbox.enqueue('k-a', 'order_paid', email('alice@example.com', 'k-a'));
    x.outbox.enqueue('k-b', 'order_paid', email('bob@example.com', 'k-b'));
    x.outbox.markFailed(a.id, 8, 'gave up', true);
    const dead = await (await x.call('GET', '/api/notifications?status=dead', { token: TOKEN })).json();
    expect(dead.rows.map((r: any) => r.id)).toEqual([a.id]);
    const pending = await (await x.call('GET', '/api/notifications?status=pending&limit=1', { token: TOKEN })).json();
    expect(pending.rows.length).toBe(1);
    expect(pending.rows[0].status).toBe('pending');
    expect((await x.call('GET', '/api/notifications?status=lost', { token: TOKEN })).status).toBe(400);
    expect((await x.call('GET', '/api/notifications?limit=-1', { token: TOKEN })).status).toBe(400);
  });

  it('requeues a dead letter (fresh attempts) and refuses anything else', async () => {
    const x = s();
    const { cookie } = await x.signIn(OPERATOR);
    const a = x.outbox.enqueue('k-a', 'order_paid', email('alice@example.com', 'k-a'));
    const b = x.outbox.enqueue('k-b', 'order_paid', email('bob@example.com', 'k-b'));
    x.outbox.markFailed(a.id, 8, 'gave up', true);
    expect(x.outbox.get(a.id)!.status).toBe('dead');

    const res = await x.call('POST', `/api/notifications/${a.id}/requeue`, { cookie, origin: ORIGIN });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id: a.id, status: 'pending' });
    const row = x.outbox.get(a.id)!;
    expect(row.status).toBe('pending');
    expect(row.attempts).toBe(0);
    expect(x.logs().some((l) => l.msg === 'dead letter requeued by operator' && (l.fields as any).actor === OPERATOR)).toBe(true);

    expect((await x.call('POST', `/api/notifications/${a.id}/requeue`, { cookie, origin: ORIGIN })).status).toBe(409);
    expect((await x.call('POST', `/api/notifications/${b.id}/requeue`, { cookie, origin: ORIGIN })).status).toBe(409);
    expect((await x.call('POST', '/api/notifications/999/requeue', { cookie, origin: ORIGIN })).status).toBe(404);
    expect((await x.call('POST', '/api/notifications/abc/requeue', { cookie, origin: ORIGIN })).status).toBe(400);
    expect((await x.call('GET', `/api/notifications/${a.id}/requeue`, { cookie })).status).toBe(405);
  });
});

// ---------------------------------------------------------------------------

const NOW = T0;
const MIN = 60_000;
const HOUR = 60 * MIN;

function healthBody(lastSuccess: Record<string, number | undefined>) {
  const intervals: Record<string, number> = { recheckDomains: 15 * MIN, renewCertificates: HOUR, backupDatabase: 6 * HOUR, drainNotifications: MIN };
  return {
    status: 'ok',
    jobs: Object.entries(intervals).map(([name, intervalMs]) => ({
      name,
      intervalMs,
      running: false,
      runs: 3,
      lastOutcome: lastSuccess[name] ? 'ok' : 'error',
      lastSuccessAt: lastSuccess[name],
      ...(lastSuccess[name] ? {} : { lastError: 'send failed for dave@example.org' }),
    })),
  };
}
function metricsText(o: { cert: number; backupAt: number; dead: number }) {
  return [
    '# HELP ops_cert_min_days_remaining Fewest days left on any active certificate.',
    '# TYPE ops_cert_min_days_remaining gauge',
    `ops_cert_min_days_remaining ${o.cert}`,
    '# TYPE ops_backup_last_success_timestamp_seconds gauge',
    `ops_backup_last_success_timestamp_seconds ${o.backupAt / 1000}`,
    '# TYPE ops_notification_outbox gauge',
    'ops_notification_outbox{status="pending"} 2',
    `ops_notification_outbox{status="dead"} ${o.dead}`,
    `ops_job_last_success_timestamp_seconds{job="recheckDomains"} ${(NOW - 5 * MIN) / 1000}`,
    'ops_job_duration_seconds_bucket{job="backupDatabase",le="+Inf"} 3',
    'secret_internal_metric{path="/x"} 1',
  ].join('\n');
}

interface Seen { url: string; auth: string | null }
function fakeFetch(routes: { health?: () => Response; metrics?: () => Response; fail?: boolean }, seen: Seen[]) {
  return async (url: string, init?: RequestInit) => {
    seen.push({ url, auth: new Headers(init?.headers).get('authorization') });
    if (routes.fail) throw new TypeError('connect ECONNREFUSED 127.0.0.1:3024');
    if (url.endsWith('/__healthz')) return routes.health ? routes.health() : new Response('nf', { status: 404 });
    if (url.endsWith('/__metrics')) return routes.metrics ? routes.metrics() : new Response('nf', { status: 404 });
    return new Response('nf', { status: 404 });
  };
}
const METRICS_TOKEN = 'm'.repeat(24);

describe('Ops status', () => {
  it('parses Prometheus text including labels and escapes', () => {
    const p = parsePrometheus('# c\na{x="1",y="q\\"uote"} 2.5\nb 3 1700000000\nbad line here\nc{le="+Inf"} +Inf\n');
    expect(p).toEqual([
      { name: 'a', labels: { x: '1', y: 'q"uote' }, value: 2.5 },
      { name: 'b', labels: {}, value: 3 },
      { name: 'c', labels: { le: '+Inf' }, value: Infinity },
    ]);
    expect(parseOpsUrl(undefined)).toBeUndefined();
    expect(parseOpsUrl('http://127.0.0.1:3024/')).toBe('http://127.0.0.1:3024');
    expect(() => parseOpsUrl('http://u:p@x')).toThrow();
  });

  it('healthy: everything fresh, bearer sent server-side only', async () => {
    const seen: Seen[] = [];
    const ops = createOpsStatusSource({
      baseUrl: 'http://ops.internal:3024',
      metricsToken: METRICS_TOKEN,
      now: () => NOW,
      fetch: fakeFetch({
        health: () => Response.json(healthBody({ recheckDomains: NOW - 5 * MIN, renewCertificates: NOW - 30 * MIN, backupDatabase: NOW - 2 * HOUR, drainNotifications: NOW - 20_000 })),
        metrics: () => new Response(metricsText({ cert: 61, backupAt: NOW - 2 * HOUR, dead: 0 })),
      }, seen),
    });
    const x = s({ ops });
    const res = await x.call('GET', '/api/ops/status', { token: TOKEN });
    const raw = await res.text();
    expect(res.status).toBe(200);
    expect(raw).not.toContain(METRICS_TOKEN);
    expect(raw).not.toContain('secret_internal_metric');
    expect(raw).not.toContain('# HELP');
    const d = JSON.parse(raw);
    expect(d).toMatchObject({ configured: true, reachable: true, metricsAvailable: true, certMinDaysRemaining: 61, certWarn: false, deadLetters: 0 });
    expect(d.health).toEqual({ httpStatus: 200, status: 'ok' });
    expect(d.backup.stale).toBe(false);
    expect(d.jobs.map((j: any) => j.name)).toEqual(['backupDatabase', 'drainNotifications', 'recheckDomains', 'renewCertificates']);
    expect(d.jobs.every((j: any) => j.stale === false)).toBe(true);
    expect(d.errors).toEqual([]);
    expect(seen.find((r) => r.url.endsWith('/__metrics'))!.auth).toBe(`Bearer ${METRICS_TOKEN}`);
    expect(seen.find((r) => r.url.endsWith('/__healthz'))!.auth).toBeNull();
  });

  it('stale: jobs and backup older than 2x interval, low certs and dead letters flagged', async () => {
    const ops = createOpsStatusSource({
      baseUrl: 'http://ops.internal:3024',
      metricsToken: METRICS_TOKEN,
      now: () => NOW,
      fetch: fakeFetch({
        health: () => Response.json(healthBody({ recheckDomains: NOW - 31 * MIN, renewCertificates: NOW - 90 * MIN, backupDatabase: NOW - 13 * HOUR, drainNotifications: undefined })),
        metrics: () => new Response(metricsText({ cert: 9, backupAt: NOW - 13 * HOUR, dead: 4 })),
      }, []),
    });
    const d = await ops.read();
    const byName = Object.fromEntries(d.jobs.map((j) => [j.name, j]));
    expect(byName.recheckDomains!.stale).toBe(true); // 31 min > 2 x 15 min
    expect(byName.renewCertificates!.stale).toBe(false); // 90 min < 2 h
    expect(byName.backupDatabase!.stale).toBe(true);
    expect(byName.drainNotifications!.stale).toBe(true); // never succeeded
    expect(byName.drainNotifications!.lastError).toBe('send failed for d***@example.org');
    expect(d.backup.stale).toBe(true);
    expect(d.certWarn).toBe(true);
    expect(d.deadLetters).toBe(4);
  });

  it('unreachable: reports it without throwing, everything stale', async () => {
    const ops = createOpsStatusSource({ baseUrl: 'http://ops.internal:3024', metricsToken: METRICS_TOKEN, now: () => NOW, fetch: fakeFetch({ fail: true }, []) });
    const x = s({ ops });
    const d = await (await x.call('GET', '/api/ops/status', { token: TOKEN })).json();
    expect(d.reachable).toBe(false);
    expect(d.health).toBeNull();
    expect(d.certMinDaysRemaining).toBeNull();
    expect(d.deadLetters).toBeNull();
    expect(d.backup.stale).toBe(true);
    expect(d.jobs.every((j: any) => j.stale)).toBe(true);
    expect(d.errors.some((e: string) => e.startsWith('healthz unreachable'))).toBe(true);
    expect(d.errors.some((e: string) => e.startsWith('metrics unreachable'))).toBe(true);
  });

  it('health without a metrics token still works; non-200 metrics is reported', async () => {
    const noToken = createOpsStatusSource({
      baseUrl: 'http://ops.internal:3024',
      now: () => NOW,
      fetch: fakeFetch({ health: () => Response.json(healthBody({ recheckDomains: NOW - MIN, renewCertificates: NOW - MIN, backupDatabase: NOW - MIN, drainNotifications: NOW - MIN })) }, []),
    });
    const a = await noToken.read();
    expect(a.reachable).toBe(true);
    expect(a.metricsAvailable).toBe(false);
    expect(a.backup.stale).toBe(false); // falls back to the job's lastSuccessAt
    expect(a.errors.some((e) => e.includes('OPS_METRICS_TOKEN'))).toBe(true);

    const unauthorized = createOpsStatusSource({
      baseUrl: 'http://ops.internal:3024',
      metricsToken: METRICS_TOKEN,
      now: () => NOW,
      fetch: fakeFetch({ health: () => Response.json({ status: 'stopping', jobs: [] }, { status: 503 }), metrics: () => new Response('no', { status: 401 }) }, []),
    });
    const b = await unauthorized.read();
    expect(b.health).toEqual({ httpStatus: 503, status: 'stopping' });
    expect(b.errors).toContain('metrics: HTTP 401');
    expect(b.errors).toContain('healthz: HTTP 503');
  });

  it('not configured without YOURWEI_OPS_URL', async () => {
    const x = s();
    const d = await (await x.call('GET', '/api/ops/status', { token: TOKEN })).json();
    expect(d.configured).toBe(false);
  });
});

describe('page shell', () => {
  it('uses nonces, no inline handlers, no innerHTML, tabs and a mobile viewport', async () => {
    const x = s();
    const res = await x.call('GET', '/');
    const html = await res.text();
    const csp = res.headers.get('content-security-policy')!;
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)![1]!;
    expect(csp).toContain(`style-src 'nonce-${nonce}'`);
    const scripts = html.match(/<script\b[^>]*>/g)!;
    const styles = html.match(/<style\b[^>]*>/g)!;
    expect(scripts.length).toBe(1);
    expect(styles.length).toBe(1);
    expect(scripts[0]).toBe(`<script nonce="${nonce}">`);
    expect(styles[0]).toBe(`<style nonce="${nonce}">`);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
    expect(html).not.toMatch(/style="/);
    expect(html).not.toMatch(/javascript:/i);
    for (const t of ['tab-domains', 'tab-notifications', 'tab-ops']) expect(html).toContain(`id="${t}"`);
    expect(html).toContain('role="tablist"');
    expect(html).toContain('ArrowRight');
    expect(html).toContain('name="viewport" content="width=device-width, initial-scale=1"');
    expect(html).toContain('@media (max-width:600px)');

    const again = await (await x.call('GET', '/')).text();
    expect(again).not.toContain(nonce);
    expect(() => renderAdminPage('bad"nonce')).toThrow();
  });
});

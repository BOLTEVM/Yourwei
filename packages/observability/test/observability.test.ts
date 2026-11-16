import { describe, expect, it } from 'bun:test';
import {
  createLogger,
  createMetrics,
  metricsRoute,
  redact,
  requestObserver,
  REDACTED,
  DROPPED_SERIES_METRIC,
} from '../src/index';

function capture(level?: 'debug' | 'info' | 'warn' | 'error', env: Record<string, string> = {}) {
  const lines: string[] = [];
  const log = createLogger('test', { sink: (l) => lines.push(l), now: () => 0, env, ...(level ? { level } : {}) });
  return { log, lines, parsed: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>) };
}

describe('createLogger', () => {
  it('writes one JSON line with ts, level, logger, msg, fields', () => {
    const { log, parsed } = capture('debug');
    log.info('hello', { a: 1 });
    expect(parsed()).toEqual([{ ts: '1970-01-01T00:00:00.000Z', level: 'info', logger: 'test', msg: 'hello', fields: { a: 1 } }]);
  });

  it('filters by LOG_LEVEL from env and by explicit level', () => {
    const fromEnv = capture(undefined, { LOG_LEVEL: 'WARN' });
    fromEnv.log.info('no');
    fromEnv.log.warn('yes');
    fromEnv.log.error('yes');
    expect(fromEnv.parsed().map((l) => l.level)).toEqual(['warn', 'error']);
    const bogus = capture(undefined, { LOG_LEVEL: 'loud' });
    bogus.log.debug('no');
    bogus.log.info('yes');
    expect(bogus.lines).toHaveLength(1);
  });

  it('child loggers bind fields; call-site fields win', () => {
    const { log, parsed } = capture('info');
    const child = log.child({ job: 'backup', run: 1 }).child({ run: 2 });
    child.info('x', { extra: true });
    child.info('y', { job: 'override' });
    expect(parsed()[0]!.fields).toEqual({ job: 'backup', run: 2, extra: true });
    expect((parsed()[1]!.fields as Record<string, unknown>).job).toBe('override');
  });

  it('redacts sensitive keys at any depth, in arrays, maps, errors and headers', () => {
    const { log, lines, parsed } = capture('info');
    const err = Object.assign(new Error('boom'), { apiToken: 'tok_live_1' });
    log.info('req', {
      user: 'alice',
      password: 'hunter2',
      nested: { deeper: { Authorization: 'Bearer abc', ok: 'visible', list: [{ sessionCookie: 'c=1' }, { privateKey: '0xdead' }] } },
      webhook: { stripeSignature: 't=1,v1=xx' },
      clientSecret: { anything: 'even objects' },
      map: new Map([['refresh_token', 'r'], ['safe', 's']]),
      headers: new Headers({ cookie: 'sid=1', 'content-type': 'text/plain' }),
      err,
      big: 10n,
    });
    const raw = lines.join('\n');
    for (const secret of ['hunter2', 'Bearer abc', 'c=1', '0xdead', 't=1,v1=xx', 'even objects', 'sid=1', 'tok_live_1']) {
      expect(raw).not.toContain(secret);
    }
    const f = parsed()[0]!.fields as any;
    expect(f.user).toBe('alice');
    expect(f.password).toBe(REDACTED);
    expect(f.nested.deeper.Authorization).toBe(REDACTED);
    expect(f.nested.deeper.ok).toBe('visible');
    expect(f.nested.deeper.list[0].sessionCookie).toBe(REDACTED);
    expect(f.nested.deeper.list[1].privateKey).toBe(REDACTED);
    expect(f.map.refresh_token).toBe(REDACTED);
    expect(f.map.safe).toBe('s');
    expect(f.headers['content-type']).toBe('text/plain');
    expect(f.err.message).toBe('boom');
    expect(f.err.apiToken).toBe(REDACTED);
    expect(f.big).toBe('10');
  });

  it('redacts bound child fields and survives cycles', () => {
    const { log, lines } = capture('info');
    const cyclic: Record<string, unknown> = { name: 'c' };
    cyclic.self = cyclic;
    log.child({ secretKey: 'bound-secret' }).info('x', { cyclic });
    expect(lines[0]).not.toContain('bound-secret');
    expect(lines[0]).toContain('[Circular]');
  });

  it('redact() keeps shared (non-cyclic) references', () => {
    const shared = { v: 1 };
    expect(redact({ a: shared, b: shared })).toEqual({ a: { v: 1 }, b: { v: 1 } });
  });
});

describe('createMetrics', () => {
  it('renders the Prometheus 0.0.4 text format (golden)', () => {
    const m = createMetrics();
    const c = m.counter('jobs_total', 'Jobs run.', ['job', 'outcome']);
    c.inc({ job: 'backup', outcome: 'ok' });
    c.inc({ job: 'backup', outcome: 'ok' }, 2);
    c.inc({ job: 'we"ird\\job\nname', outcome: 'error' });
    const g = m.gauge('queue_depth', 'Pending items.\nSecond line \\ backslash.');
    g.set(undefined, 7);
    g.dec(undefined, 2);
    const h = m.histogram('latency_seconds', 'Latency.', ['route'], [0.1, 1]);
    h.observe({ route: '/a' }, 0.05);
    h.observe({ route: '/a' }, 0.5);
    h.observe({ route: '/a' }, 3);
    expect(m.toPrometheus()).toBe(
      [
        '# HELP jobs_total Jobs run.',
        '# TYPE jobs_total counter',
        'jobs_total{job="backup",outcome="ok"} 3',
        'jobs_total{job="we\\"ird\\\\job\\nname",outcome="error"} 1',
        '# HELP queue_depth Pending items.\\nSecond line \\\\ backslash.',
        '# TYPE queue_depth gauge',
        'queue_depth 5',
        '# HELP latency_seconds Latency.',
        '# TYPE latency_seconds histogram',
        'latency_seconds_bucket{route="/a",le="0.1"} 1',
        'latency_seconds_bucket{route="/a",le="1"} 2',
        'latency_seconds_bucket{route="/a",le="+Inf"} 3',
        'latency_seconds_sum{route="/a"} 3.55',
        'latency_seconds_count{route="/a"} 3',
        `# HELP ${DROPPED_SERIES_METRIC} Observations dropped because a metric hit its label-cardinality cap.`,
        `# TYPE ${DROPPED_SERIES_METRIC} counter`,
        '',
      ].join('\n'),
    );
  });

  it('caps label cardinality per metric and counts drops', () => {
    const m = createMetrics({ maxSeriesPerMetric: 3 });
    const c = m.counter('hits_total', 'Hits.', ['path']);
    for (let i = 0; i < 10; i++) c.inc({ path: `/p/${i}` });
    c.inc({ path: '/p/0' }); // existing series still counts
    expect(c.get({ path: '/p/0' })).toBe(2);
    expect(c.get({ path: '/p/5' })).toBe(0);
    expect(m.droppedSeries()).toBe(7);
    const text = m.toPrometheus();
    expect(text.match(/^hits_total\{/gm)).toHaveLength(3);
    expect(text).toContain(`${DROPPED_SERIES_METRIC}{metric="hits_total"} 7`);
  });

  it('rejects unknown labels, bad names, negative counter increments and conflicting re-registration', () => {
    const m = createMetrics();
    const c = m.counter('a_total', 'A.', ['x']);
    expect(() => c.inc({ y: 1 })).toThrow(/no label/);
    expect(() => c.inc({ x: 1 }, -1)).toThrow();
    expect(() => m.counter('bad-name', 'B.')).toThrow();
    expect(() => m.gauge('a_total', 'A.', ['x'])).toThrow(/different/);
    expect(m.counter('a_total', 'A.', ['x'])).toBe(c);
    expect(() => m.histogram('h', 'H.', ['le'])).toThrow();
  });
});

describe('requestObserver', () => {
  const quiet = () => {
    const lines: string[] = [];
    return { lines, log: createLogger('http', { level: 'debug', sink: (l) => lines.push(l) }) };
  };

  it('records method/route/status/duration with a caller-supplied route and passes X-Request-Id through', async () => {
    const m = createMetrics();
    const { log } = quiet();
    let t = 0;
    const wrap = requestObserver(m, log, { route: (req) => (new URL(req.url).pathname.startsWith('/orders/') ? '/orders/:id' : 'other'), now: () => t });
    const handler = wrap(async () => { t += 120; return new Response('ok', { status: 201 }); });
    const res = await handler(new Request('https://x.test/orders/abc123', { headers: { 'x-request-id': 'req-1' } }));
    expect(res.status).toBe(201);
    expect(res.headers.get('x-request-id')).toBe('req-1');
    const text = m.toPrometheus();
    expect(text).toContain('http_requests_total{method="GET",route="/orders/:id",status="201"} 1');
    expect(text).toContain('http_request_duration_seconds_sum{method="GET",route="/orders/:id"} 0.12');
    expect(text).not.toContain('abc123');
  });

  it('generates a request id when the incoming one is missing or hostile, and logs thrown errors with it', async () => {
    const m = createMetrics();
    const { log, lines } = quiet();
    const handler = requestObserver(m, log, { generateId: () => 'gen-1' })(() => { throw new Error('kaput'); });
    const res = await handler(new Request('https://x.test/', { method: 'POST', headers: { 'x-request-id': 'bad id <script>"injected"' } }));
    expect(res.status).toBe(500);
    expect(res.headers.get('x-request-id')).toBe('gen-1');
    expect(await res.json()).toEqual({ error: 'internal_error', requestId: 'gen-1' });
    const logged = lines.map((l) => JSON.parse(l));
    expect(logged.some((l) => l.level === 'error' && l.fields.requestId === 'gen-1' && l.fields.error.message === 'kaput')).toBe(true);
    expect(m.toPrometheus()).toContain('http_requests_total{method="POST",route="all",status="500"} 1');
  });

  it('works on responses with immutable headers', async () => {
    const m = createMetrics();
    const { log } = quiet();
    const frozen = Response.redirect('https://x.test/elsewhere', 302);
    const res = await requestObserver(m, log)(() => frozen)(new Request('https://x.test/'));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://x.test/elsewhere');
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });
});

describe('metricsRoute', () => {
  const m = createMetrics();
  m.counter('up_total', 'Up.').inc();
  const route = metricsRoute(m, { token: 't'.repeat(32) });

  it('requires a strong token at construction', () => {
    expect(() => metricsRoute(m, { token: '' })).toThrow();
    expect(() => metricsRoute(m, { token: 'short' })).toThrow();
  });
  it('ignores other paths', () => {
    expect(route(new Request('http://h/__healthz'))).toBeNull();
  });
  it('401s without or with a wrong bearer token', () => {
    expect(route(new Request('http://h/__metrics'))!.status).toBe(401);
    expect(route(new Request('http://h/__metrics', { headers: { authorization: `Bearer ${'x'.repeat(32)}` } }))!.status).toBe(401);
  });
  it('405s non-GET', () => {
    expect(route(new Request('http://h/__metrics', { method: 'POST' }))!.status).toBe(405);
  });
  it('serves the exposition with the right content type', async () => {
    const res = route(new Request('http://h/__metrics', { headers: { authorization: `Bearer ${'t'.repeat(32)}` } }))!;
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/plain; version=0.0.4; charset=utf-8');
    expect(await res.text()).toContain('up_total 1');
  });
});

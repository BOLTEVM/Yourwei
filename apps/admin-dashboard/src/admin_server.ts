import {
  AuthError,
  assertSameOrigin,
  createAuthRoutes,
  type RequestIpSource,
  type SqliteAuthService,
  type TokenBucketLimiter,
} from '@yourwei/auth';
import type { CertificateProvider, DnsLookup, EdgeConfig } from '@yourwei/domain-manager';
import type { SqliteOutbox } from '@yourwei/notifications';
import { createMetrics, requestObserver, type Logger, type Metrics } from '@yourwei/observability';
import { HttpError, appCsp, errorResponse, harden, html, json, newNonce, readJsonBody } from './domains/http.js';
import { createDomainRoutes, type AdminDomainStore } from './domains/server.js';
import { listOutbox, parseLimit, parseOutboxId, parseStatusFilter } from './notifications.js';
import { createOperatorGate, type Operator } from './operator_auth.js';
import type { OpsStatusSource } from './ops_status.js';
import { renderAdminPage } from './ui.js';

export interface AdminServerOptions {
  /** Wallet sign-in. Use a dedicated auth DB and SIWE domain (e.g. admin.yourwei.store). */
  auth: SqliteAuthService;
  /** Operator allowlist (checksummed or lowercase). Must not be empty. */
  operators: readonly string[];
  /** Optional break-glass bearer for automation, >= 32 chars. Every use is logged. */
  breakGlassToken?: string;
  /** Origins accepted on cookie-authenticated state changes. Default: auth.allowedUriOrigins. */
  allowedOrigins?: readonly string[];
  edge: EdgeConfig;
  store: AdminDomainStore;
  outbox: SqliteOutbox;
  /** Ops-worker status reader. Omit to show "not configured". */
  ops?: OpsStatusSource;
  /** DNS resolvers used by re-verify; defaults to the public quorum. */
  resolvers?: DnsLookup[];
  /** When set, a re-verify that passes DNS also provisions/renews the certificate. */
  certificates?: CertificateProvider;
  logger: Logger;
  metrics?: Metrics;
  /** POST /auth/nonce limiter (per client IP). Default: the auth package default. */
  nonceLimiter?: TokenBucketLimiter;
  now?: () => number;
}

export type AdminFetchHandler = (req: Request, server?: RequestIpSource) => Promise<Response>;

/** Bounded route label for metrics and logs (never the raw path). */
export function adminRouteLabel(req: Request): string {
  const parts = new URL(req.url).pathname.split('/').filter(Boolean);
  if (parts.length === 0) return '/';
  if (parts[0] === 'healthz' && parts.length === 1) return '/healthz';
  if (parts[0] === 'auth') return parts.length === 2 && ['nonce', 'verify', 'logout', 'me'].includes(parts[1]!) ? `/auth/${parts[1]}` : '/auth/other';
  if (parts[0] !== 'api') return 'other';
  if (parts[1] === 'domains' && parts.length === 2) return '/api/domains';
  if (parts[1] === 'stores' && parts[3] === 'domains') {
    if (parts.length === 4) return '/api/stores/:storeId/domains';
    if (parts.length === 5) return '/api/stores/:storeId/domains/:domain';
    if (parts.length === 6 && ['primary', 'canonical', 'verify'].includes(parts[5]!)) return `/api/stores/:storeId/domains/:domain/${parts[5]}`;
  }
  if (parts[1] === 'notifications') {
    if (parts.length === 2) return '/api/notifications';
    if (parts.length === 4 && parts[3] === 'requeue') return '/api/notifications/:id/requeue';
  }
  if (parts[1] === 'ops' && parts[2] === 'status' && parts.length === 3) return '/api/ops/status';
  return '/api/other';
}

/**
 * Platform operator console.
 *
 *   GET  /                               dashboard shell (no data)
 *   GET  /healthz                        {ok:true}
 *   POST /auth/nonce, POST /auth/verify, POST /auth/logout, GET /auth/me   wallet sign-in
 *   GET/POST/PUT/DELETE /api/domains..., /api/stores/:storeId/domains...    see createDomainRoutes
 *   GET  /api/notifications?status=all|pending|sending|sent|dead&limit=N
 *   POST /api/notifications/:id/requeue  dead letter back to pending
 *   GET  /api/ops/status                 ops-worker summary (health + metrics, server-side)
 *
 * /auth/verify only issues a session to allowlisted operators; every /api
 * request re-checks the allowlist. Cookie-authenticated state changes must be
 * same-origin.
 */
export function createAdminServer(opts: AdminServerOptions): AdminFetchHandler {
  if (!opts?.auth) throw new Error('createAdminServer requires auth');
  if (!opts.outbox) throw new Error('createAdminServer requires outbox');
  const logger = opts.logger;
  const now = opts.now ?? Date.now;
  const allowedOrigins = opts.allowedOrigins ?? opts.auth.allowedUriOrigins;
  const gate = createOperatorGate({
    auth: opts.auth,
    operators: opts.operators,
    breakGlassToken: opts.breakGlassToken,
    allowedOrigins,
    logger,
  });
  const domains = createDomainRoutes({
    edge: opts.edge,
    store: opts.store,
    resolvers: opts.resolvers,
    certificates: opts.certificates,
    logger,
    now,
  });
  const allowedDomains = opts.auth.allowedDomains;
  const authRoutes = createAuthRoutes(opts.auth, {
    allowedOrigins,
    nonceLimiter: opts.nonceLimiter,
    // The SIWE domain is the request host when it is allowlisted, else the first
    // configured domain (e.g. behind a proxy that rewrites Host).
    domainFor: (req) => {
      const host = new URL(req.url).host.toLowerCase();
      return allowedDomains.includes(host) ? host : allowedDomains[0]!;
    },
  });

  async function verify(req: Request): Promise<Response> {
    try {
      assertSameOrigin(req, allowedOrigins);
    } catch (e) {
      if (e instanceof AuthError) return json({ error: e.code }, e.status);
      throw e;
    }
    const body = await readJsonBody(req, 16 * 1024);
    if (typeof body.message !== 'string' || typeof body.signature !== 'string' || !/^0x[0-9a-fA-F]+$/.test(body.signature)) {
      throw new HttpError(400, 'message and signature required');
    }
    let session;
    try {
      session = await opts.auth.verifySiwe(body.message, body.signature as `0x${string}`);
    } catch (e) {
      if (e instanceof AuthError) {
        logger.info('operator sign-in failed', { code: e.code });
        return json({ error: e.code }, e.status);
      }
      throw e;
    }
    if (!gate.isOperator(session.address)) {
      await opts.auth.revokeSession(session.sessionId);
      logger.warn('sign-in refused: address is not an operator', { address: session.address });
      return json({ error: 'forbidden', message: 'This address is not an operator' }, 403);
    }
    logger.info('operator signed in', { address: session.address });
    return json({ address: session.address, expiresAt: session.expiresAt, operator: true }, 200, {
      'Set-Cookie': opts.auth.sessionCookie(session),
    });
  }

  async function me(req: Request): Promise<Response> {
    const s = await opts.auth.getSession(req);
    if (!s) return json({ error: 'unauthenticated' }, 401);
    return json({ address: s.address, expiresAt: s.expiresAt, operator: gate.isOperator(s.address) });
  }

  async function api(req: Request, parts: string[], who: Operator): Promise<Response> {
    const m = req.method;
    const actor = who.id;
    const d = await domains(req, parts, actor);
    if (d) return d;

    if (parts[1] === 'notifications') {
      if (parts.length === 2) {
        if (m !== 'GET') throw new HttpError(405, 'Method not allowed');
        const q = new URL(req.url).searchParams;
        return json(listOutbox(opts.outbox, parseStatusFilter(q.get('status')), parseLimit(q.get('limit'))));
      }
      if (parts.length === 4 && parts[3] === 'requeue') {
        if (m !== 'POST') throw new HttpError(405, 'Method not allowed');
        const id = parseOutboxId(parts[2]);
        const row = opts.outbox.get(id);
        if (!row) throw new HttpError(404, 'Notification not found');
        if (row.status !== 'dead') throw new HttpError(409, `Notification ${id} is ${row.status}, not dead`);
        if (!opts.outbox.requeueDead(id)) throw new HttpError(409, `Notification ${id} is no longer dead`);
        logger.info('dead letter requeued by operator', { actor, notificationId: id, template: row.template });
        return json({ ok: true, id, status: 'pending' });
      }
    }

    if (parts[1] === 'ops' && parts[2] === 'status' && parts.length === 3) {
      if (m !== 'GET') throw new HttpError(405, 'Method not allowed');
      if (!opts.ops) return json({ configured: false, reachable: false, errors: ['YOURWEI_OPS_URL is not set'], jobs: [] });
      return json(await opts.ops.read());
    }

    throw new HttpError(404, 'Not found');
  }

  async function route(req: Request, server?: RequestIpSource): Promise<Response> {
    const url = new URL(req.url);
    const parts = url.pathname.split('/').filter(Boolean);
    const m = req.method;

    if (parts.length === 0) {
      if (m !== 'GET' && m !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      const nonce = newNonce();
      return html(renderAdminPage(nonce), appCsp(nonce));
    }
    if (parts[0] === 'healthz' && parts.length === 1) return json({ ok: true });

    if (parts[0] === 'auth') {
      if (url.pathname === '/auth/verify') {
        if (m !== 'POST') return json({ error: 'method_not_allowed' }, 405);
        return verify(req);
      }
      if (url.pathname === '/auth/me') {
        if (m !== 'GET') return json({ error: 'method_not_allowed' }, 405);
        return me(req);
      }
      const res = await authRoutes(req, server);
      return res ? harden(res) : json({ error: 'not_found' }, 404);
    }

    if (parts[0] !== 'api') throw new HttpError(404, 'Not found');
    const clientIp = server?.requestIP(req)?.address ?? null;
    const who = await gate.require(req, adminRouteLabel(req), clientIp);
    return api(req, parts, who);
  }

  const observe = requestObserver<[server?: RequestIpSource]>(opts.metrics ?? createMetrics(), logger, {
    prefix: 'admin_http',
    route: (req) => adminRouteLabel(req),
  });

  return observe(async (req, server) => {
    try {
      return await route(req, server);
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) {
        return json({ error: e.message }, 401, { 'WWW-Authenticate': 'Bearer realm="yourwei-admin"' });
      }
      if (!(e instanceof HttpError)) {
        const res = errorResponse(e);
        if (res.status >= 500) logger.error('admin request failed', { route: adminRouteLabel(req), error: e });
        return res;
      }
      return errorResponse(e);
    }
  });
}

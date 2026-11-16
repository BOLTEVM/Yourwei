import { assertSameOrigin } from './csrf.js';
import { PrivyVerifier } from './privy.js';
import { AuthError } from './errors.js';
import { createNonceRateLimiter, type TokenBucketLimiter } from './rate_limit.js';
import type { SqliteAuthService } from './sqlite_auth_service.js';

export interface AuthRoutesOptions {
  /** Origins allowed to POST (CSRF). Default: the service's allowed URI origins. */
  allowedOrigins?: readonly string[];
  /** Limits POST /auth/nonce per client IP. Default: burst 10, then 1 per 6 s. */
  nonceLimiter?: TokenBucketLimiter;
  /**
   * Resolves the client IP. Default: Bun's server.requestIP(req) (the second
   * fetch argument). Only trust X-Forwarded-For here if a proxy you run sets it.
   */
  clientIp?: (req: Request, server?: RequestIpSource) => string | null;
  /**
   * Resolves the SIWE domain for a request. Default: the Host of req.url. Must
   * be one of the service's allowed domains or the nonce request is refused.
   */
  domainFor?: (req: Request) => string;
  /** Path prefix. Default '/auth'. */
  prefix?: string;
  /** Enables POST /auth/privy and advertises the app id via GET /auth/config. */
  privy?: PrivyVerifier | null;
}

export interface RequestIpSource {
  requestIP(req: Request): { address: string } | null;
}

export type AuthRouteHandler = (req: Request, server?: RequestIpSource) => Promise<Response | null>;

const MAX_BODY = 16 * 1024;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const type = req.headers.get('content-type') ?? '';
  if (!type.toLowerCase().startsWith('application/json')) throw new AuthError(400, 'bad_request', 'expected application/json');
  const text = await req.text();
  if (text.length > MAX_BODY) throw new AuthError(400, 'bad_request', 'body too large');
  let body: unknown;
  try {
    body = text.length === 0 ? {} : JSON.parse(text);
  } catch {
    throw new AuthError(400, 'bad_request', 'invalid JSON');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new AuthError(400, 'bad_request', 'expected a JSON object');
  return body as Record<string, unknown>;
}

/**
 * Fetch handler for the wallet sign-in endpoints. Returns null for paths it
 * does not own so callers can chain it in front of their own router.
 *
 *   POST /auth/nonce   {address, chainId}       -> {nonce, message}
 *   POST /auth/verify  {message, signature}     -> {address, expiresAt} + Set-Cookie
 *   POST /auth/logout                           -> {ok:true} + cleared cookie
 *   GET  /auth/me      [?storeId=]              -> {address, expiresAt, role?} or 401
 *   GET  /auth/config                           -> {privy: {appId, clientId?} | null}
 *   POST /auth/privy   {accessToken, address?}  -> {address, expiresAt, via:'privy'} + Set-Cookie
 *        409 privy_no_wallet: the client must create an embedded wallet, then retry.
 */
export function createAuthRoutes(auth: SqliteAuthService, opts: AuthRoutesOptions = {}): AuthRouteHandler {
  const prefix = (opts.prefix ?? '/auth').replace(/\/$/, '');
  const allowedOrigins = opts.allowedOrigins ?? auth.allowedUriOrigins;
  const limiter = opts.nonceLimiter ?? createNonceRateLimiter();
  const clientIp = opts.clientIp ?? ((req: Request, server?: RequestIpSource) => server?.requestIP(req)?.address ?? null);
  const domainFor = opts.domainFor ?? ((req: Request) => new URL(req.url).host);

  return async (req, server) => {
    const path = new URL(req.url).pathname;
    if (path !== prefix && !path.startsWith(`${prefix}/`)) return null;
    const route = path.slice(prefix.length);
    try {
      if (route === '/nonce' && req.method === 'POST') {
        assertSameOrigin(req, allowedOrigins);
        const ip = clientIp(req, server) ?? 'unknown';
        if (!limiter.take(`nonce:${ip}`)) {
          const retry = Math.ceil(limiter.retryAfterMs(`nonce:${ip}`) / 1000);
          return json({ error: 'rate_limited' }, 429, { 'retry-after': String(retry) });
        }
        const body = await readJson(req);
        if (typeof body.address !== 'string') throw new AuthError(400, 'bad_request', 'address required');
        if (typeof body.chainId !== 'number') throw new AuthError(400, 'bad_request', 'chainId required');
        const { nonce, message } = await auth.createNonce(domainFor(req));
        return json({ nonce, message: message(body.address, body.chainId) });
      }
      if (route === '/verify' && req.method === 'POST') {
        assertSameOrigin(req, allowedOrigins);
        const body = await readJson(req);
        if (typeof body.message !== 'string' || typeof body.signature !== 'string') {
          throw new AuthError(400, 'bad_request', 'message and signature required');
        }
        const s = await auth.verifySiwe(body.message, body.signature as `0x${string}`);
        return json({ address: s.address, expiresAt: s.expiresAt }, 200, { 'set-cookie': auth.sessionCookie(s) });
      }
      if (route === '/config' && req.method === 'GET') {
        const p = opts.privy;
        return json({ privy: p ? { appId: p.appId, ...(p.clientId ? { clientId: p.clientId } : {}) } : null });
      }
      if (route === '/privy' && req.method === 'POST') {
        assertSameOrigin(req, allowedOrigins);
        const p = opts.privy;
        if (!p) throw new AuthError(404, 'privy_disabled', 'email sign-in is not enabled');
        const ip = clientIp(req, server) ?? 'unknown';
        if (!limiter.take(`privy:${ip}`)) {
          const retry = Math.ceil(limiter.retryAfterMs(`privy:${ip}`) / 1000);
          return json({ error: 'rate_limited' }, 429, { 'retry-after': String(retry) });
        }
        const body = await readJson(req);
        if (typeof body.accessToken !== 'string') throw new AuthError(400, 'bad_request', 'accessToken required');
        if (body.address !== undefined && typeof body.address !== 'string') throw new AuthError(400, 'bad_request', 'address must be a string');
        const claims = await p.verifyAccessToken(body.accessToken);
        const identity = await p.getIdentity(claims.userId);
        const address = PrivyVerifier.chooseWallet(identity, body.address as string | undefined);
        const s = await auth.createVerifiedSession(address, domainFor(req), 'privy');
        return json({ address: s.address, expiresAt: s.expiresAt, via: 'privy' }, 200, { 'set-cookie': auth.sessionCookie(s) });
      }
      if (route === '/logout' && req.method === 'POST') {
        assertSameOrigin(req, allowedOrigins);
        await auth.logout(req);
        return json({ ok: true }, 200, { 'set-cookie': auth.clearCookie() });
      }
      if (route === '/me' && req.method === 'GET') {
        const s = await auth.getSession(req);
        if (!s) return json({ error: 'unauthenticated' }, 401);
        const storeId = new URL(req.url).searchParams.get('storeId');
        const out: Record<string, unknown> = { address: s.address, expiresAt: s.expiresAt };
        if (storeId) out.role = await auth.roleFor(storeId, s.address);
        return json(out);
      }
      if (['/nonce', '/verify', '/logout', '/me', '/config', '/privy'].includes(route)) return json({ error: 'method_not_allowed' }, 405);
      return json({ error: 'not_found' }, 404);
    } catch (e) {
      if (e instanceof AuthError) return json({ error: e.code, message: e.message }, e.status);
      throw e;
    }
  };
}

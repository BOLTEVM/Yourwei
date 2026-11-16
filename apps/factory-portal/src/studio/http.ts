import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Short-lived preview capability: `<expiresAtMs>.<hex hmac(storeId|scope|expiresAt)>`.
 * The sandboxed preview iframe runs in an opaque origin and carries no
 * session, so an authed API call mints one of these for exactly one store and
 * one preview target (`page:home`, `product:<slug>`, `legal:<kind>`), and the
 * iframe carries it as `?t=`. The key is per process: a restart invalidates
 * outstanding preview URLs, which only live five minutes anyway.
 */
export class PreviewTokens {
  private readonly key: Buffer;
  constructor(
    readonly ttlMs = 5 * 60_000,
    key?: Uint8Array
  ) {
    this.key = key ? Buffer.from(key) : randomBytes(32);
  }

  private mac(storeId: string, scope: string, exp: number): Buffer {
    return createHmac('sha256', this.key).update(`${storeId}|${scope}|${exp}`).digest();
  }

  mint(storeId: string, now: number, scope = ''): { token: string; expiresAt: number } {
    const expiresAt = now + this.ttlMs;
    return { token: `${expiresAt}.${this.mac(storeId, scope, expiresAt).toString('hex')}`, expiresAt };
  }

  verify(storeId: string, token: string | null, now: number, scope = ''): boolean {
    if (!token) return false;
    const m = /^(\d{1,15})\.([0-9a-f]{64})$/.exec(token);
    if (!m) return false;
    const exp = Number(m[1]);
    if (!(exp > now) || exp - now > this.ttlMs) return false;
    return timingSafeEqual(Buffer.from(m[2]!, 'hex'), this.mac(storeId, scope, exp));
  }
}

/** Hard cap on JSON request bodies accepted by the Builder Studio API. */
export const MAX_JSON_BODY_BYTES = 256 * 1024;
/** Cap for PUT /draft: a whole SiteManifest (the published-site store accepts up to 4 MiB). */
export const MAX_DRAFT_BODY_BYTES = 4 * 1024 * 1024 + 64 * 1024;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

const BASE_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
};

/** CSP for API (JSON) responses: nothing may load or frame it. */
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export function newNonce(): string {
  return randomBytes(18).toString('base64');
}

/** CSP for the studio shell: only the inline nonce'd script/style, same-origin fetch and frames. */
export function appCsp(
  nonce: string,
  mediaOrigins: readonly string[] = [],
  extra: { connect?: readonly string[]; frame?: readonly string[] } = {},
): string {
  const media = [...new Set(['https://cdn.yourwei.store', ...mediaOrigins])].join(' ');
  const connect = ["'self'", ...(extra.connect ?? [])].join(' ');
  const frame = ["'self'", ...(extra.frame ?? [])].join(' ');
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    `img-src 'self' data: blob: ${media}`,
    `connect-src ${connect}`,
    `frame-src ${frame}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/**
 * CSP for the compiled storefront preview. `sandbox allow-scripts` (no
 * allow-same-origin) makes the document an opaque origin even when opened
 * directly. Only scripts carrying this response's nonce run: the compiled
 * page's own runtime and the studio's inline-edit bridge. connect-src 'none'
 * keeps the preview from calling any API.
 */
export function previewCsp(nonce: string, mediaOrigins: readonly string[] = []): string {
  const media = [...new Set(['https://cdn.yourwei.store', ...mediaOrigins])].join(' ');
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    `img-src data: blob: ${media}`,
    `media-src ${media}`,
    'font-src data:',
    "connect-src 'none'",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Security-Policy': API_CSP,
      'X-Frame-Options': 'DENY',
      ...extra,
    },
  });
}

export function html(body: string, csp: string, frameable = false): Response {
  return new Response(body, {
    status: 200,
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': csp,
      'X-Frame-Options': frameable ? 'SAMEORIGIN' : 'DENY',
    },
  });
}

export function errorResponse(e: unknown): Response {
  if (e instanceof HttpError) {
    return json({ error: e.message, ...(e.details !== undefined ? (e.details as Record<string, unknown>) : {}) }, e.status);
  }
  const name = (e as { name?: string } | null)?.name;
  const message = e instanceof Error ? e.message : String(e);
  if (name === 'AuthError') {
    const status = (e as { status?: number }).status ?? 403;
    const code = (e as { code?: string }).code ?? 'forbidden';
    return json({ error: code, message }, status);
  }
  const issues = zodIssues(e);
  if (issues) return json({ error: 'validation_failed', issues }, 422);
  if (name === 'SitePublishError') {
    const raw = (e as { issues?: unknown }).issues;
    const list = Array.isArray(raw) ? raw.map((m) => ({ path: '', message: String(m) })) : [];
    return json({ error: message, issues: list }, 422);
  }
  if (name === 'DraftTooLargeError') return json({ error: message }, 413);
  if (name === 'DomainValidationError') return json({ error: message }, 400);
  if (name === 'DomainConflictError') return json({ error: message }, 409);
  return json({ error: 'Internal error' }, 500);
}

export interface ValidationIssue {
  path: string;
  message: string;
}

/** Recognises a ZodError structurally so the app does not need its own zod dependency. */
export function zodIssues(e: unknown): ValidationIssue[] | null {
  if (!e || typeof e !== 'object' || (e as { name?: unknown }).name !== 'ZodError') return null;
  const raw = (e as { issues?: unknown }).issues;
  if (!Array.isArray(raw)) return null;
  return raw.slice(0, 50).map((i: { path?: unknown; message?: unknown }) => ({
    path: Array.isArray(i.path) ? i.path.join('.') : '',
    message: typeof i.message === 'string' ? i.message : 'Invalid value',
  }));
}

/**
 * Reads a JSON object body with a hard byte cap. Checks the declared length
 * first, then counts streamed bytes so a missing/lying Content-Length cannot
 * bypass the limit.
 */
export async function readJsonBody(req: Request, limit = MAX_JSON_BODY_BYTES, optional = false): Promise<Record<string, unknown>> {
  if (optional && (!req.body || req.headers.get('content-length') === '0')) return {};
  const type = (req.headers.get('content-type') ?? '').toLowerCase();
  if (!type.startsWith('application/json')) throw new HttpError(415, 'Content-Type must be application/json');
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > limit) throw new HttpError(413, `Body exceeds ${limit} bytes`);
  if (!req.body) throw new HttpError(400, 'Request body is required');

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(413, `Body exceeds ${limit} bytes`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    bytes.set(c, off);
    off += c.byteLength;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new HttpError(400, 'Body is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'Body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function requireId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    throw new HttpError(400, `${field} must be 1-64 characters of letters, digits, "_" or "-"`);
  }
  return value;
}

export function requireString(value: unknown, field: string, max = 200): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    throw new HttpError(400, `${field} must be a non-empty string of at most ${max} characters`);
  }
  return value.trim();
}

export function requireInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 10_000) {
    throw new HttpError(400, `${field} must be a non-negative integer`);
  }
  return value;
}

/** Decodes one path segment; rejects malformed escapes and over-long values. */
export function segment(raw: string | undefined, field: string, max = 253): string {
  if (raw === undefined) throw new HttpError(404, 'Not found');
  let v: string;
  try {
    v = decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, `Malformed ${field}`);
  }
  if (v.length === 0 || v.length > max) throw new HttpError(400, `Invalid ${field}`);
  return v;
}

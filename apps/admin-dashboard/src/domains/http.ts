import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Hard cap on JSON request bodies accepted by the admin API. */
export const MAX_JSON_BODY_BYTES = 256 * 1024;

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

/** CSP for the dashboard shell: only the inline nonce'd script/style and same-origin fetch. */
export function appCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "img-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/** Minimum break-glass bearer token length; shorter secrets are refused at startup. */
export const MIN_ADMIN_TOKEN_LENGTH = 32;

/**
 * Constant-time bearer check. Both sides are hashed first so the comparison
 * length never depends on the presented value.
 */
export function bearerMatches(header: string | null, expected: string): boolean {
  if (!header) return false;
  const m = /^Bearer[ ]+(\S+)\s*$/i.exec(header);
  const presented = m?.[1] ?? '';
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b) && presented.length > 0;
}

/** Adds the console's security headers to a response built elsewhere (e.g. @yourwei/auth routes). */
export function harden(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(BASE_HEADERS)) headers.set(k, v);
  headers.set('Content-Security-Policy', API_CSP);
  headers.set('X-Frame-Options', 'DENY');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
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
    return json({ error: e.message, ...(e.details !== undefined ? { details: e.details } : {}) }, e.status);
  }
  const issues = zodIssues(e);
  if (issues) return json({ error: 'Layout validation failed', issues }, 422);
  const name = (e as { name?: string } | null)?.name;
  const message = e instanceof Error ? e.message : String(e);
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
export async function readJsonBody(req: Request, limit = MAX_JSON_BODY_BYTES): Promise<Record<string, unknown>> {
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

import { AuthError } from './errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function normalizeOrigin(o: string): string | null {
  try {
    const u = new URL(o);
    if (u.origin === 'null') return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * CSRF guard for state-changing requests. Safe methods pass.
 *
 * - If an Origin header is present it must exactly match one of
 *   `allowedOrigins` (scheme + host + port). `Origin: null` is rejected.
 * - Otherwise Sec-Fetch-Site must be `same-origin`.
 * - With neither header the request is rejected: every browser that can
 *   carry the session cookie sends at least one of them on a POST.
 *
 * Throws AuthError(403, 'csrf').
 */
export function assertSameOrigin(req: Request, allowedOrigins: readonly string[]): void {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return;
  const allowed = new Set(allowedOrigins.map(normalizeOrigin).filter((o): o is string => o !== null));
  const origin = req.headers.get('origin');
  if (origin !== null) {
    const n = normalizeOrigin(origin);
    // Origin must be exactly an origin: no path, query or trailing slash.
    if (n === null || n !== origin.toLowerCase() || !allowed.has(n)) {
      throw new AuthError(403, 'csrf', 'cross-origin request rejected');
    }
    return;
  }
  const site = req.headers.get('sec-fetch-site');
  if (site === 'same-origin') return;
  throw new AuthError(403, 'csrf', site === null ? 'missing Origin header' : `Sec-Fetch-Site ${site} rejected`);
}

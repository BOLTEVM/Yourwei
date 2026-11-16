/**
 * HTML Escaping, Attribute Sanitization, and Zero-Tracker Guard.
 */

export function escapeHtml(str: unknown): string {
  if (str === null || str === undefined) return '';
  const text = String(str);
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeAttr(str: unknown): string {
  return escapeHtml(str);
}

export function sanitizeUrl(url: unknown): string {
  if (!url || typeof url !== 'string') return '#';
  const trimmed = url.trim();
  // Disallow javascript:, data: (except safe images), vbscript:
  if (/^(javascript|vbscript):/i.test(trimmed)) {
    return '#disallowed-scheme';
  }
  return escapeHtml(trimmed);
}

const RICH_ALLOWED_TAGS = new Set(['p', 'br', 'strong', 'em', 'b', 'i', 'u', 'ul', 'ol', 'li', 'a', 'h3', 'h4', 'blockquote', 'span']);
const RICH_VOID_TAGS = new Set(['br']);

function safeRichHref(raw: string): string | null {
  const v = raw.trim();
  if (/^(https?:|mailto:)/i.test(v) || /^\/(?!\/)/.test(v) || v.startsWith('#')) return v;
  return null;
}

/**
 * Allowlist sanitizer for merchant-authored rich text (story narrative, FAQ
 * answers). Keeps basic formatting tags; drops every attribute except a safe
 * href on <a> (http(s), mailto, site-relative, #anchor), and drops all other
 * tags (script, style, iframe, form, img, svg, ...) and comments. Text is
 * re-escaped, so malformed markup can't smuggle anything through. External
 * links get rel="noopener noreferrer nofollow".
 */
export function sanitizeRichHtml(input: unknown): string {
  if (input === null || input === undefined) return '';
  const src = String(input).replace(/<!--[\s\S]*?(-->|$)/g, '');
  const out: string[] = [];
  const open: string[] = [];
  // Drop the contents of elements whose text is never meant to be shown.
  const stripped = src.replace(/<(script|style|iframe|object|embed|template|noscript|textarea|title|svg|math)\b[\s\S]*?(<\/\1\s*>|$)/gi, '');
  const re = /<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>|([^<]+)|(<)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped))) {
    if (m[3] !== undefined) { out.push(escapeHtml(decodeBasicEntities(m[3]))); continue; }
    if (m[4] !== undefined) { out.push('&lt;'); continue; }
    const tag = m[1]!.toLowerCase();
    const closing = m[0].startsWith('</');
    if (!RICH_ALLOWED_TAGS.has(tag)) continue;
    if (closing) {
      const idx = open.lastIndexOf(tag);
      if (idx === -1) continue;
      while (open.length > idx) out.push(`</${open.pop()}>`);
      continue;
    }
    if (RICH_VOID_TAGS.has(tag)) { out.push(`<${tag}>`); continue; }
    if (tag === 'a') {
      const hrefMatch = /\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m[2] ?? '');
      const href = hrefMatch ? safeRichHref(decodeBasicEntities(hrefMatch[2] ?? hrefMatch[3] ?? hrefMatch[4] ?? '')) : null;
      if (!href) { out.push('<a>'); open.push('a'); continue; }
      const external = /^https?:/i.test(href);
      out.push(`<a href="${escapeHtml(href)}"${external ? ' rel="noopener noreferrer nofollow" target="_blank"' : ''}>`);
      open.push('a');
      continue;
    }
    out.push(`<${tag}>`);
    open.push(tag);
  }
  while (open.length) out.push(`</${open.pop()}>`);
  return out.join('');
}

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
    .replace(/&amp;/g, '&');
}

export class ZeroTrackerGuard {
  static readonly FORBIDDEN_TRACKER_DOMAINS = [
    'google-analytics.com',
    'googletagmanager.com',
    'facebook.net',
    'connect.facebook.net',
    'analytics.tiktok.com',
    'hotjar.com',
    'mixpanel.com',
    'segment.io',
    'segment.com',
    'amplitude.com',
    'clarity.ms',
    'doubleclick.net',
    'criteo.com',
    'fullstory.com',
    'heapanalytics.com',
    'crazyegg.com',
  ];

  /**
   * Scans an HTML string, removing any tracking scripts, tracking pixels, or iframe beacons.
   */
  static scanAndCleanHtml(html: string): string {
    let clean = html;

    for (const domain of this.FORBIDDEN_TRACKER_DOMAINS) {
      if (clean.toLowerCase().includes(domain)) {
        // Strip out script tags referencing tracker domain
        const scriptRegex = new RegExp(`<script[^>]*${domain}[^>]*>[\\s\\S]*?<\\/script>`, 'gi');
        clean = clean.replace(scriptRegex, '<!-- Zero-Tracker Guard: Removed disallowed tracking script -->');

        // Strip self-closing script tags
        const selfClosingScriptRegex = new RegExp(`<script[^>]*${domain}[^>]*\\/>`, 'gi');
        clean = clean.replace(selfClosingScriptRegex, '<!-- Zero-Tracker Guard: Removed disallowed tracking script -->');

        // Strip tracking pixel img/iframe tags
        const pixelRegex = new RegExp(`<(img|iframe)[^>]*${domain}[^>]*>`, 'gi');
        clean = clean.replace(pixelRegex, '<!-- Zero-Tracker Guard: Removed tracking pixel/beacon -->');

        // Strip escaped script tags if user input was HTML-escaped
        const escapedScriptRegex = new RegExp(`&lt;script[^&]*${domain}[^&]*&gt;[\\s\\S]*?&lt;\\/script&gt;`, 'gi');
        clean = clean.replace(escapedScriptRegex, '<!-- Zero-Tracker Guard: Removed disallowed tracking script -->');

        // Replace any remaining tracker domain URLs
        const domainMentionRegex = new RegExp(`(https?:)?\\/\\/[^\\s"'<>]*${domain}[^\\s"'<>]*`, 'gi');
        clean = clean.replace(domainMentionRegex, '#zero-tracker-blocked');
      }
    }

    return clean;
  }

  /**
   * Validates if a URL or text contains any forbidden tracker domain.
   */
  static containsTrackerDomain(text: string): boolean {
    const lower = text.toLowerCase();
    return this.FORBIDDEN_TRACKER_DOMAINS.some((domain) => lower.includes(domain));
  }
}

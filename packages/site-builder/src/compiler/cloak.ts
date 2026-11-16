/**
 * Image "cloaking": DETERRENCE ONLY, NOT PROTECTION.
 *
 * Blocks still emit <canvas class="yourwei-cloaked-canvas" data-src=...>.
 * The old unscrambler drew the tiles back in identity order from the original
 * URL, so the image was never scrambled and any scraper could read data-src.
 * This pass replaces each such canvas (and its <noscript> fallback) with a
 * plain, accessible <img loading="lazy">. When cloaking is enabled it also
 * carries data attributes describing a FUTURE pre-scrambled source
 * (data-yw-scrambled-src, data-yw-cloak-seed, data-yw-cloak-tiles). Nothing
 * reads them yet.
 *
 * A real implementation would need: (1) the media pipeline to serve a
 * server-side tile-permuted image derived from a secret per-asset or
 * per-session seed (BotSentinel.scrambleCanvasTiles is a starting point, but
 * it must not use a seed published in the page); (2) the inverse permutation
 * delivered to the client separately (e.g. a short-lived signed endpoint),
 * never in the HTML; (3) the original URL kept private (signed, expiring CDN
 * URLs) or the protection is void; (4) a <noscript>/alt strategy that does not
 * leak the original. Even then a headless browser can screenshot the canvas,
 * so it only raises cost; it cannot prevent copying.
 */
import { sanitizeUrl } from './sanitize.js';

interface CloakSource { display: string; scrambled?: string }

const URL_KEYS: Array<[string, string]> = [
  ['url', 'cloakedUrl'],
  ['mediaUrl', 'cloakedMediaUrl'],
];

/**
 * Walks block props and maps the URL a block put in data-src (cloaked || url,
 * already escaped) to the original image and the future scrambled source.
 */
export function collectCloakSources(root: unknown): Map<string, CloakSource> {
  const map = new Map<string, CloakSource>();
  const seen = new Set<unknown>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const obj = node as Record<string, unknown>;
    for (const [plainKey, cloakKey] of URL_KEYS) {
      const plain = typeof obj[plainKey] === 'string' ? (obj[plainKey] as string) : undefined;
      const cloaked = typeof obj[cloakKey] === 'string' ? (obj[cloakKey] as string) : undefined;
      if (!plain && !cloaked) continue;
      const key = sanitizeUrl(cloaked || plain);
      if (!map.has(key)) {
        map.set(key, {
          display: sanitizeUrl(plain || cloaked),
          scrambled: cloaked && cloaked !== plain ? sanitizeUrl(cloaked) : undefined,
        });
      }
    }
    Object.values(obj).forEach(walk);
  };
  walk(root);
  return map;
}

function attrs(fragment: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)="([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(fragment)) !== null) out[(m[1] as string).toLowerCase()] = m[2] as string;
  return out;
}

const CANVAS_RE =
  /<canvas\b([^>]*\bclass="yourwei-cloaked-canvas"[^>]*)>\s*<\/canvas>(\s*<noscript>\s*(<img\b[^>]*>)\s*<\/noscript>)?/g;

/**
 * Replaces cloaked canvases with honest <img> elements. Attribute values are
 * reused as already escaped by the blocks; nothing is decoded.
 */
export function replaceCloakedCanvases(
  html: string,
  sources: Map<string, CloakSource>,
  cloakingEnabled: boolean,
): string {
  return html.replace(CANVAS_RE, (_all, canvasAttrs: string, _ns: string | undefined, noscriptImg: string | undefined) => {
    const a = attrs(canvasAttrs);
    const imgAlt = noscriptImg ? attrs(noscriptImg).alt : undefined;
    const alt = imgAlt ?? a['aria-label'] ?? '';
    const dataSrc = a['data-src'] ?? '';
    const src = sources.get(dataSrc) ?? { display: dataSrc };
    const parts = [
      `<img src="${src.display}"`,
      `alt="${alt}"`,
      'loading="lazy" decoding="async" class="yourwei-cloak-img"',
      `style="${a.style ?? 'width:100%;height:100%;object-fit:cover;display:block;'}"`,
    ];
    if (cloakingEnabled) {
      parts.push('data-yw-cloak="deterrence-only"');
      if (a['data-seed']) parts.push(`data-yw-cloak-seed="${a['data-seed']}"`);
      if (a['data-tiles']) parts.push(`data-yw-cloak-tiles="${a['data-tiles']}"`);
      if (src.scrambled) parts.push(`data-yw-scrambled-src="${src.scrambled}"`);
    }
    return parts.join(' ') + '>';
  });
}

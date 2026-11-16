import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve, sep } from 'node:path';
import { assertSafeKey, detectImageType, mediaKey, type BlobStorage, type MediaLookup } from '@yourwei/media';

export interface MediaCdnOptions {
  media: MediaLookup;
  storage: BlobStorage;
  /** Directory served at /templates/. Default: apps/media-cdn/static/templates. */
  templatesDir?: string;
}

export const DEFAULT_TEMPLATES_DIR = fileURLToPath(new URL('../static/templates', import.meta.url));

const MEDIA_PATH = /^\/m\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})\/([a-f0-9]{32})\.(png|jpg|webp|gif|avif)$/;

function baseHeaders(): Headers {
  return new Headers({
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'",
    'cross-origin-resource-policy': 'cross-origin',
    'referrer-policy': 'no-referrer',
  });
}

function notFound(): Response {
  const h = baseHeaders();
  h.set('content-type', 'text/plain; charset=utf-8');
  h.set('cache-control', 'no-store');
  return new Response('Not found', { status: 404, headers: h });
}

function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === '*') return true;
  return header.split(',').some((t) => t.trim().replace(/^W\//, '') === etag);
}

/** Parses a single `bytes=` range. Returns null for "ignore the header", 'invalid' for 416. */
export function parseRange(header: string, size: number): { start: number; end: number } | null | 'invalid' {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null; // multi-range or unknown unit: serve the whole body (allowed by RFC 9110)
  const [, a, b] = m;
  if (a === '' && b === '') return 'invalid';
  let start: number;
  let end: number;
  if (a === '') {
    const n = Number(b);
    if (n === 0) return 'invalid';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(a);
    end = b === '' ? size - 1 : Math.min(Number(b), size - 1);
  }
  if (start >= size || start > end) return 'invalid';
  return { start, end };
}

function serveBytes(req: Request, bytes: Uint8Array, contentType: string, etag: string, cacheControl: string): Response {
  const h = baseHeaders();
  h.set('cache-control', cacheControl);
  h.set('etag', etag);
  h.set('accept-ranges', 'bytes');
  h.set('vary', 'Accept-Encoding');
  if (etagMatches(req.headers.get('if-none-match'), etag)) {
    return new Response(null, { status: 304, headers: h });
  }
  h.set('content-type', contentType);
  const head = req.method === 'HEAD';
  const rangeHeader = req.headers.get('range');
  const ifRange = req.headers.get('if-range');
  if (rangeHeader && (!ifRange || ifRange.trim() === etag)) {
    const r = parseRange(rangeHeader, bytes.length);
    if (r === 'invalid') {
      h.set('content-range', `bytes */${bytes.length}`);
      h.delete('content-type');
      return new Response(null, { status: 416, headers: h });
    }
    if (r) {
      const part = bytes.subarray(r.start, r.end + 1);
      h.set('content-range', `bytes ${r.start}-${r.end}/${bytes.length}`);
      h.set('content-length', String(part.length));
      return new Response(head ? null : (part as Uint8Array<ArrayBuffer>), { status: 206, headers: h });
    }
  }
  h.set('content-length', String(bytes.length));
  return new Response(head ? null : (bytes as Uint8Array<ArrayBuffer>), { status: 200, headers: h });
}

const IMMUTABLE = 'public, max-age=31536000, immutable';
/** Template placeholders can be regenerated under the same name, so they are not immutable. */
const TEMPLATE_CACHE = 'public, max-age=86400';

/**
 * GET/HEAD handler for cdn.yourwei.store:
 *   /m/<storeId>/<id>.<ext>  uploaded media (content-addressed, immutable)
 *   /templates/<path>        honest placeholder images for the starter templates
 * Everything else is 404.
 */
export function createMediaCdnHandler(opts: MediaCdnOptions): (req: Request) => Promise<Response> {
  const templatesDir = resolve(opts.templatesDir ?? DEFAULT_TEMPLATES_DIR);
  const templateCache = new Map<string, { bytes: Uint8Array; type: string; etag: string }>();

  return async (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const h = baseHeaders();
      h.set('allow', 'GET, HEAD');
      return new Response(null, { status: 405, headers: h });
    }
    let path: string;
    try {
      path = new URL(req.url).pathname;
    } catch {
      return notFound();
    }

    const m = MEDIA_PATH.exec(path);
    if (m) {
      const [, storeId, id, ext] = m as unknown as [string, string, string, string];
      const rec = await opts.media.get(storeId, id);
      if (!rec || !rec.url.endsWith(`/${id}.${ext}`)) return notFound();
      const blob = await opts.storage.get(mediaKey(storeId, id, ext));
      if (!blob) return notFound();
      return serveBytes(req, blob.bytes, rec.mime, `"${id}"`, IMMUTABLE);
    }

    if (path.startsWith('/templates/')) {
      const rel = path.slice('/templates/'.length);
      try {
        assertSafeKey(rel);
      } catch {
        return notFound();
      }
      let entry = templateCache.get(rel);
      if (!entry) {
        const file = resolve(join(templatesDir, ...rel.split('/')));
        if (!file.startsWith(templatesDir + sep)) return notFound();
        let bytes: Uint8Array;
        try {
          bytes = new Uint8Array(await readFile(file));
        } catch {
          return notFound();
        }
        // Type from the bytes, not the name: the placeholders are PNGs even
        // where the template URL says .jpg.
        const type = detectImageType(bytes);
        if (!type) return notFound();
        entry = { bytes, type, etag: `"${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}"` };
        templateCache.set(rel, entry);
      }
      return serveBytes(req, entry.bytes, entry.type, entry.etag, TEMPLATE_CACHE);
    }

    return notFound();
  };
}

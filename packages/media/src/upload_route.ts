import { MediaError } from './errors.js';
import { MAX_UPLOAD_BYTES, type MediaService } from './media_service.js';

export interface MediaUploadRouteOptions {
  /**
   * Resolve the acting user for this store or throw. An error carrying
   * `status` 401/403 (e.g. AuthError from @yourwei/auth) becomes that status.
   */
  authorize(req: Request, storeId: string): Promise<string>;
  /** Defaults to MAX_UPLOAD_BYTES (10MB). */
  maxBytes?: number;
}

/** Room for multipart boundaries, headers and the alt field around the file. */
const MULTIPART_OVERHEAD = 64 * 1024;

const COLLECTION = /^\/api\/stores\/([^/]+)\/media\/?$/;
const ITEM = /^\/api\/stores\/([^/]+)\/media\/([^/]+)$/;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

function errorResponse(e: unknown): Response {
  if (e instanceof MediaError) return json(e.status, { error: e.message, code: e.code });
  const status = (e as { status?: unknown })?.status;
  if (status === 401 || status === 403) {
    return json(status, { error: status === 401 ? 'Sign in required' : 'Not allowed for this store', code: status === 401 ? 'unauthorized' : 'forbidden' });
  }
  console.error('[media] unexpected error', e);
  return json(500, { error: 'Internal error', code: 'internal' });
}

/** Reads the body stream, aborting as soon as it exceeds `limit` bytes. */
async function readCapped(req: Request, limit: number): Promise<Uint8Array> {
  const declared = req.headers.get('content-length');
  if (declared !== null && Number(declared) > limit) {
    throw new MediaError('too_large', `Upload is larger than ${limit} bytes`);
  }
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new MediaError('too_large', `Upload is larger than ${limit} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new MediaError('bad_request', 'Malformed path');
  }
}

/**
 * HTTP routes for the studio to mount:
 *   POST   /api/stores/:storeId/media       multipart/form-data: file, alt -> 201 { media }
 *   GET    /api/stores/:storeId/media       -> 200 { media: StoredMedia[] }
 *   DELETE /api/stores/:storeId/media/:id   -> 204
 * Returns null for paths it does not own.
 */
export function createMediaUploadRoute(media: MediaService, opts: MediaUploadRouteOptions): (req: Request) => Promise<Response | null> {
  const maxBytes = opts.maxBytes ?? MAX_UPLOAD_BYTES;
  return async (req) => {
    const path = new URL(req.url).pathname;
    const col = COLLECTION.exec(path);
    const item = col ? null : ITEM.exec(path);
    if (!col && !item) return null;
    try {
      if (col) {
        const storeId = decode(col[1]!);
        if (req.method === 'GET') {
          await opts.authorize(req, storeId);
          return json(200, { media: await media.list(storeId) });
        }
        if (req.method === 'POST') {
          // Authorize before reading the body, so anonymous clients can't make us buffer 10MB.
          const actor = await opts.authorize(req, storeId);
          const ct = req.headers.get('content-type') ?? '';
          if (!ct.toLowerCase().startsWith('multipart/form-data')) {
            throw new MediaError('bad_request', 'Expected multipart/form-data with fields "file" and "alt"');
          }
          const body = await readCapped(req, maxBytes + MULTIPART_OVERHEAD);
          let form: FormData;
          try {
            form = await new Response(body as Uint8Array<ArrayBuffer>, { headers: { 'content-type': ct } }).formData();
          } catch {
            throw new MediaError('bad_request', 'Malformed multipart body');
          }
          const file = form.get('file');
          const alt = form.get('alt');
          if (!file || typeof file === 'string') throw new MediaError('bad_request', 'Missing "file" field');
          if (file.size > maxBytes) throw new MediaError('too_large', `File is larger than ${maxBytes} bytes`);
          const bytes = new Uint8Array(await file.arrayBuffer());
          const stored = await media.upload(storeId, { bytes, filename: file.name ?? 'upload', alt: typeof alt === 'string' ? alt : '' }, actor);
          return json(201, { media: stored });
        }
        return new Response(null, { status: 405, headers: { allow: 'GET, POST' } });
      }
      const storeId = decode(item![1]!);
      const id = decode(item![2]!);
      if (req.method === 'DELETE') {
        await opts.authorize(req, storeId);
        await media.remove(storeId, id);
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 405, headers: { allow: 'DELETE' } });
    } catch (e) {
      return errorResponse(e);
    }
  };
}

import { createHash } from 'node:crypto';
import { MediaError } from './errors.js';
import { DEFAULT_IMAGE_LIMITS, inspectImage, type ImageLimits } from './image.js';
import type { BlobStorage } from './storage.js';
import { SqliteMediaStore, type MediaRow } from './sqlite_media_store.js';

/** Contract section 6 (docs/SWARM_CONTRACTS.md). */
export interface StoredMedia {
  id: string; url: string; mime: string; bytes: number;
  width?: number; height?: number; alt: string; storeId: string;
}
export interface MediaService {
  upload(storeId: string, file: { bytes: Uint8Array; filename: string; alt: string }, by: string): Promise<StoredMedia>;
  list(storeId: string): Promise<StoredMedia[]>;
  remove(storeId: string, id: string): Promise<void>;
}

/** Read side used by the CDN: a deleted record must 404 even if a blob lingers. */
export interface MediaLookup {
  get(storeId: string, id: string): Promise<StoredMedia | null>;
}

export const DEFAULT_CDN_BASE_URL = 'https://cdn.yourwei.store';
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export interface MediaServiceOptions {
  /** SQLite path (YOURWEI_DB_PATH) or an open store. */
  db: string | SqliteMediaStore;
  storage: BlobStorage;
  cdnBaseUrl?: string;
  maxBytes?: number;
  imageLimits?: Partial<ImageLimits>;
  /** Per-store quota. Defaults: 500MB, 2000 files. */
  quotaBytes?: number;
  quotaCount?: number;
  /** Per-store upload rate limit: `rateLimit.max` uploads per `rateLimit.windowMs`. Default 60 per 10 minutes. */
  rateLimit?: { max: number; windowMs: number };
  now?: () => number;
}

const STORE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MEDIA_ID = /^[a-f0-9]{32}$/;

export function assertStoreId(storeId: string): void {
  if (typeof storeId !== 'string' || !STORE_ID.test(storeId)) throw new MediaError('invalid_store', 'Invalid store id');
}
export function isMediaId(id: string): boolean {
  return MEDIA_ID.test(id);
}
export function mediaKey(storeId: string, id: string, ext: string): string {
  return `m/${storeId}/${id}.${ext}`;
}

/** Keeps the base name only; anything outside [A-Za-z0-9._-] becomes '-'. Never used as a path. */
export function sanitizeFilename(name: string): string {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 100);
  return cleaned || 'upload';
}

export function normalizeAlt(alt: unknown): string {
  // Strip control characters, collapse whitespace.
  const s = typeof alt === 'string' ? alt.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
  if (s.length < 1 || s.length > 250) {
    throw new MediaError('alt_required', 'Alt text is required (1-250 characters) so the image is accessible');
  }
  return s;
}

class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number, private readonly now: () => number) {}
  take(key: string): void {
    const t = this.now();
    const list = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      const retry = Math.ceil((list[0]! + this.windowMs - t) / 1000);
      throw new MediaError('rate_limited', `Too many uploads for this store; try again in ${retry}s`);
    }
    list.push(t);
    this.hits.set(key, list);
  }
}

export class SqliteMediaService implements MediaService, MediaLookup {
  readonly store: SqliteMediaStore;
  private readonly storage: BlobStorage;
  private readonly base: string;
  private readonly maxBytes: number;
  private readonly limits: ImageLimits;
  private readonly quotaBytes: number;
  private readonly quotaCount: number;
  private readonly limiter: SlidingWindowLimiter;
  private readonly now: () => number;
  /** Per-store serialisation inside this process (put/insert/delete ordering). */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(opts: MediaServiceOptions) {
    this.store = typeof opts.db === 'string' ? new SqliteMediaStore(opts.db) : opts.db;
    this.storage = opts.storage;
    this.base = (opts.cdnBaseUrl ?? DEFAULT_CDN_BASE_URL).replace(/\/+$/, '');
    this.maxBytes = opts.maxBytes ?? MAX_UPLOAD_BYTES;
    this.limits = { ...DEFAULT_IMAGE_LIMITS, ...opts.imageLimits };
    this.quotaBytes = opts.quotaBytes ?? 500 * 1024 * 1024;
    this.quotaCount = opts.quotaCount ?? 2000;
    this.now = opts.now ?? Date.now;
    const rl = opts.rateLimit ?? { max: 60, windowMs: 10 * 60_000 };
    this.limiter = new SlidingWindowLimiter(rl.max, rl.windowMs, this.now);
  }

  get maxUploadBytes(): number {
    return this.maxBytes;
  }

  private withLock<T>(storeId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(storeId) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.locks.set(storeId, tail);
    void tail.then(() => { if (this.locks.get(storeId) === tail) this.locks.delete(storeId); });
    return run;
  }

  private toStored(r: MediaRow): StoredMedia {
    const m: StoredMedia = {
      id: r.id,
      url: `${this.base}/m/${r.storeId}/${r.id}.${r.ext}`,
      mime: r.mime,
      bytes: r.bytes,
      alt: r.alt,
      storeId: r.storeId,
    };
    if (r.width !== null) m.width = r.width;
    if (r.height !== null) m.height = r.height;
    return m;
  }

  async upload(storeId: string, file: { bytes: Uint8Array; filename: string; alt: string }, by: string): Promise<StoredMedia> {
    assertStoreId(storeId);
    const alt = normalizeAlt(file.alt);
    if (!(file.bytes instanceof Uint8Array)) throw new MediaError('bad_request', 'file.bytes must be a Uint8Array');
    if (file.bytes.length > this.maxBytes) {
      throw new MediaError('too_large', `File is ${file.bytes.length} bytes; the maximum is ${this.maxBytes}`);
    }
    this.limiter.take(storeId);
    const img = inspectImage(file.bytes, this.limits);
    const id = createHash('sha256').update(img.bytes).digest('hex').slice(0, 32);

    return this.withLock(storeId, async () => {
      const existing = this.store.get(storeId, id);
      if (existing) return this.toStored(existing);
      const check = (u: { count: number; bytes: number }): void => {
        if (u.count + 1 > this.quotaCount) throw new MediaError('quota_count', `This store has reached its limit of ${this.quotaCount} files`);
        if (u.bytes + img.bytes.length > this.quotaBytes) {
          throw new MediaError('quota_bytes', `This upload would exceed the store's ${Math.round(this.quotaBytes / 1048576)}MB media quota`);
        }
      };
      check(this.store.usage(storeId)); // cheap pre-check before writing the blob
      const key = mediaKey(storeId, id, img.ext);
      await this.storage.put(key, img.bytes, img.mime);
      try {
        const { row } = this.store.insertIfAbsent({
          storeId, id, ext: img.ext, mime: img.mime, bytes: img.bytes.length,
          width: img.width, height: img.height, alt, filename: sanitizeFilename(file.filename),
          uploadedBy: String(by).slice(0, 200), createdAt: this.now(),
        }, check);
        return this.toStored(row);
      } catch (e) {
        if (!this.store.get(storeId, id)) await this.storage.delete(key).catch(() => undefined);
        throw e;
      }
    });
  }

  async list(storeId: string): Promise<StoredMedia[]> {
    assertStoreId(storeId);
    return this.store.list(storeId).map((r) => this.toStored(r));
  }

  async get(storeId: string, id: string): Promise<StoredMedia | null> {
    if (!STORE_ID.test(storeId) || !MEDIA_ID.test(id)) return null;
    const r = this.store.get(storeId, id);
    return r ? this.toStored(r) : null;
  }

  async remove(storeId: string, id: string): Promise<void> {
    assertStoreId(storeId);
    if (!MEDIA_ID.test(id)) throw new MediaError('invalid_id', 'Invalid media id');
    await this.withLock(storeId, async () => {
      const r = this.store.get(storeId, id);
      if (!r) throw new MediaError('not_found', 'Media not found');
      // Row first: the CDN checks the row, so the URL stops serving immediately.
      this.store.delete(storeId, id);
      await this.storage.delete(mediaKey(storeId, id, r.ext));
    });
  }

  close(): void {
    this.store.close();
  }
}

export function createMediaService(opts: MediaServiceOptions): SqliteMediaService {
  return new SqliteMediaService(opts);
}

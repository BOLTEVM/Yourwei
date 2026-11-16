import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve, sep } from 'node:path';
import { MediaError } from './errors.js';

/** Where media bytes live. Keys are slash-separated, e.g. `m/<storeId>/<id>.png`. */
export interface BlobStorage {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null>;
  delete(key: string): Promise<void>;
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/**
 * Keys are validated, never normalised: every segment must be a plain name
 * (no `..`, no empty segment, no backslash, no drive letter, no NUL, no
 * leading dot), so a key can never address a file outside the storage root.
 */
export function assertSafeKey(key: string): string[] {
  if (typeof key !== 'string' || key.length === 0 || key.length > 512) {
    throw new MediaError('invalid_key', 'Invalid storage key');
  }
  const parts = key.split('/');
  for (const p of parts) {
    if (!SEGMENT.test(p) || p.includes('..')) throw new MediaError('invalid_key', `Invalid storage key: ${JSON.stringify(key)}`);
  }
  return parts;
}

const CONTENT_TYPE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/;

/**
 * Local disk storage. Writes go to a unique temp file in the same directory
 * and are renamed into place, so readers never see a half-written blob. The
 * content type is kept in a `<file>.type` sidecar written the same way.
 */
export class LocalDiskStorage implements BlobStorage {
  readonly root: string;
  constructor(rootDir: string) {
    this.root = resolve(rootDir);
  }

  private pathFor(key: string): string {
    const parts = assertSafeKey(key);
    const p = resolve(join(this.root, ...parts));
    if (!p.startsWith(this.root + sep)) throw new MediaError('invalid_key', 'Storage key escapes the root');
    return p;
  }

  private async atomicWrite(path: string, data: Uint8Array | string): Promise<void> {
    const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, data);
      await rename(tmp, path);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
  }

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    if (!CONTENT_TYPE.test(contentType)) throw new MediaError('bad_request', 'Invalid content type');
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await this.atomicWrite(`${path}.type`, contentType);
    await this.atomicWrite(path, bytes);
  }

  async get(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
    const path = this.pathFor(key);
    try {
      const bytes = new Uint8Array(await readFile(path));
      let contentType = 'application/octet-stream';
      try {
        const t = (await readFile(`${path}.type`, 'utf8')).trim();
        if (CONTENT_TYPE.test(t)) contentType = t;
      } catch {
        /* no sidecar: generic type, the CDN serves it with nosniff */
      }
      return { bytes, contentType };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  async delete(key: string): Promise<void> {
    const path = this.pathFor(key);
    await rm(path, { force: true });
    await rm(`${path}.type`, { force: true });
  }
}

export interface S3StorageOptions {
  endpoint?: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
}

/** Object storage through Bun's built-in S3 client (works with AWS, R2, MinIO, B2...). */
export class S3Storage implements BlobStorage {
  private readonly client: InstanceType<typeof Bun.S3Client>;

  constructor(opts: S3StorageOptions) {
    this.client = new Bun.S3Client({
      bucket: opts.bucket,
      accessKeyId: opts.accessKeyId,
      secretAccessKey: opts.secretAccessKey,
      ...(opts.endpoint ? { endpoint: opts.endpoint } : {}),
      ...(opts.region ? { region: opts.region } : {}),
    });
  }

  /** Reads S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION. */
  static fromEnv(env: Record<string, string | undefined> = process.env): S3Storage {
    const bucket = env.S3_BUCKET;
    const accessKeyId = env.S3_ACCESS_KEY_ID;
    const secretAccessKey = env.S3_SECRET_ACCESS_KEY;
    if (!bucket || !accessKeyId || !secretAccessKey) {
      throw new Error('S3Storage needs S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY');
    }
    const opts: S3StorageOptions = { bucket, accessKeyId, secretAccessKey };
    if (env.S3_ENDPOINT) opts.endpoint = env.S3_ENDPOINT;
    if (env.S3_REGION) opts.region = env.S3_REGION;
    return new S3Storage(opts);
  }

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    assertSafeKey(key);
    await this.client.write(key, bytes, { type: contentType });
  }

  async get(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
    assertSafeKey(key);
    try {
      const stat = await this.client.stat(key);
      const bytes = new Uint8Array(await this.client.file(key).arrayBuffer());
      return { bytes, contentType: stat.type || 'application/octet-stream' };
    } catch (e) {
      const err = e as { code?: string; name?: string; message?: string };
      if (err.code === 'NoSuchKey' || err.name === 'NoSuchKey' || /NoSuchKey|404|not found/i.test(err.message ?? '')) return null;
      throw e;
    }
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key);
    await this.client.delete(key);
  }
}

/** S3 when S3_BUCKET is set, otherwise local disk under MEDIA_DIR (default ./data/media). */
export function storageFromEnv(env: Record<string, string | undefined> = process.env): BlobStorage {
  if (env.S3_BUCKET) return S3Storage.fromEnv(env);
  return new LocalDiskStorage(env.MEDIA_DIR || './data/media');
}

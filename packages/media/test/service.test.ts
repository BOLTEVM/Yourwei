import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LocalDiskStorage, MediaError, SqliteMediaService, assertSafeKey, createMediaUploadRoute, sanitizeFilename,
} from '../src/index.js';
import { ascii, cat, contains, jpeg, png } from './fixtures.js';

const dirs: string[] = [];
const services: SqliteMediaService[] = [];
afterEach(() => {
  for (const s of services.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(opts: Partial<ConstructorParameters<typeof SqliteMediaService>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'yourwei-media-'));
  dirs.push(dir);
  const storage = new LocalDiskStorage(join(dir, 'blobs'));
  const media = new SqliteMediaService({ db: join(dir, 'yourwei.db'), storage, ...opts });
  services.push(media);
  return { dir, storage, media };
}

async function code(p: Promise<unknown>): Promise<string> {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(MediaError);
  return (e as MediaError).code;
}

describe('MediaService', () => {
  test('upload stores stripped bytes under a content-hash id and lists it', async () => {
    const { media, storage } = setup();
    const m = await media.upload('store_a', { bytes: jpeg(64, 32, { exif: ascii('GPSLatitude=1N') }), filename: 'IMG_0001.JPG', alt: 'A mug' }, '0xabc');
    expect(m.id).toMatch(/^[a-f0-9]{32}$/);
    expect(m.url).toBe(`https://cdn.yourwei.store/m/store_a/${m.id}.jpg`);
    expect(m).toMatchObject({ mime: 'image/jpeg', width: 64, height: 32, alt: 'A mug', storeId: 'store_a' });
    const blob = await storage.get(`m/store_a/${m.id}.jpg`);
    expect(blob?.contentType).toBe('image/jpeg');
    expect(contains(blob!.bytes, 'GPSLatitude')).toBe(false);
    expect(m.bytes).toBe(blob!.bytes.length);
    expect(await media.list('store_a')).toEqual([m]);
    expect(await media.list('store_b')).toEqual([]);
  });

  test('identical uploads dedupe per store (even with different metadata)', async () => {
    const { media } = setup();
    const a = await media.upload('s1', { bytes: jpeg(8, 8, { exif: ascii('one') }), filename: 'a.jpg', alt: 'x' }, 'u');
    const b = await media.upload('s1', { bytes: jpeg(8, 8, { exif: ascii('two') }), filename: 'b.jpg', alt: 'y' }, 'u');
    expect(b.id).toBe(a.id);
    expect(b.alt).toBe('x');
    expect((await media.list('s1')).length).toBe(1);
    const c = await media.upload('s2', { bytes: jpeg(8, 8), filename: 'a.jpg', alt: 'x' }, 'u');
    expect(c.id).toBe(a.id);
    expect(c.url).toContain('/m/s2/');
  });

  test('alt text is required, store id validated, size capped', async () => {
    const { media } = setup({ maxBytes: 1000 });
    expect(await code(media.upload('s1', { bytes: png(4, 4), filename: 'a.png', alt: '  ' }, 'u'))).toBe('alt_required');
    expect(await code(media.upload('s1', { bytes: png(4, 4), filename: 'a.png', alt: 'x'.repeat(251) }, 'u'))).toBe('alt_required');
    expect(await code(media.upload('../etc', { bytes: png(4, 4), filename: 'a.png', alt: 'x' }, 'u'))).toBe('invalid_store');
    expect(await code(media.upload('s1', { bytes: cat(png(4, 4), new Uint8Array(2000)), filename: 'a.png', alt: 'x' }, 'u'))).toBe('too_large');
  });

  test('count and byte quotas', async () => {
    const { media } = setup({ quotaCount: 2 });
    await media.upload('s1', { bytes: png(4, 4), filename: 'a', alt: 'a' }, 'u');
    await media.upload('s1', { bytes: png(5, 4), filename: 'b', alt: 'b' }, 'u');
    expect(await code(media.upload('s1', { bytes: png(6, 4), filename: 'c', alt: 'c' }, 'u'))).toBe('quota_count');
    // dedupe of an existing file is not a new file
    await media.upload('s1', { bytes: png(4, 4), filename: 'a', alt: 'a' }, 'u');

    const small = setup({ quotaBytes: png(4, 4).length + 10 });
    await small.media.upload('s1', { bytes: png(4, 4), filename: 'a', alt: 'a' }, 'u');
    expect(await code(small.media.upload('s1', { bytes: png(5, 4), filename: 'b', alt: 'b' }, 'u'))).toBe('quota_bytes');
    // the refused blob was not left behind
    const files = readdirSync(join(small.dir, 'blobs', 'm', 's1')).filter((f) => !f.endsWith('.type'));
    expect(files.length).toBe(1);
  });

  test('per-store upload rate limit', async () => {
    let now = 1_000_000;
    const { media } = setup({ rateLimit: { max: 2, windowMs: 60_000 }, now: () => now });
    await media.upload('s1', { bytes: png(4, 4), filename: 'a', alt: 'a' }, 'u');
    await media.upload('s1', { bytes: png(5, 4), filename: 'a', alt: 'a' }, 'u');
    expect(await code(media.upload('s1', { bytes: png(6, 4), filename: 'a', alt: 'a' }, 'u'))).toBe('rate_limited');
    await media.upload('s2', { bytes: png(6, 4), filename: 'a', alt: 'a' }, 'u'); // other store unaffected
    now += 60_001;
    await media.upload('s1', { bytes: png(6, 4), filename: 'a', alt: 'a' }, 'u');
  });

  test('remove deletes the row and the blob', async () => {
    const { media, storage } = setup();
    const m = await media.upload('s1', { bytes: png(4, 4), filename: 'a', alt: 'a' }, 'u');
    await media.remove('s1', m.id);
    expect(await media.list('s1')).toEqual([]);
    expect(await storage.get(`m/s1/${m.id}.png`)).toBeNull();
    expect(await code(media.remove('s1', m.id))).toBe('not_found');
    expect(await code(media.remove('s1', '../../x'))).toBe('invalid_id');
  });
});

describe('storage keys', () => {
  test.each(['../x', 'm/../../x', '/etc/passwd', 'm//x', 'C:/x', 'm\\..\\x', 'm/.hidden', 'm/x\0y', '', 'm/..'])('rejects %p', async (key) => {
    expect(() => assertSafeKey(key)).toThrow(MediaError);
    const dir = mkdtempSync(join(tmpdir(), 'yourwei-key-'));
    dirs.push(dir);
    const s = new LocalDiskStorage(join(dir, 'root'));
    expect(await code(s.put(key, new Uint8Array([1]), 'image/png'))).toBe('invalid_key');
    expect(await code(s.get(key))).toBe('invalid_key');
    expect(existsSync(join(dir, 'x'))).toBe(false);
  });
  test('atomic write leaves no temp files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'yourwei-key-'));
    dirs.push(dir);
    const s = new LocalDiskStorage(dir);
    await s.put('m/s1/a.png', new Uint8Array([1, 2]), 'image/png');
    await s.put('m/s1/a.png', new Uint8Array([3]), 'image/png');
    expect(readdirSync(join(dir, 'm', 's1')).sort()).toEqual(['a.png', 'a.png.type']);
    expect((await s.get('m/s1/a.png'))?.bytes).toEqual(new Uint8Array([3]));
  });
  test('filenames are sanitised', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('C:\\Users\\me\\My Photo (1).jpg')).toBe('My-Photo-1-.jpg');
    expect(sanitizeFilename('.htaccess')).toBe('htaccess');
    expect(sanitizeFilename('')).toBe('upload');
  });
});

describe('upload route', () => {
  function route(media: SqliteMediaService, maxBytes?: number) {
    return createMediaUploadRoute(media, {
      ...(maxBytes ? { maxBytes } : {}),
      async authorize(req, storeId) {
        const who = req.headers.get('x-test-user');
        if (!who) throw Object.assign(new Error('no session'), { status: 401 });
        if (storeId !== 's1') throw Object.assign(new Error('no role'), { status: 403 });
        return who;
      },
    });
  }
  function post(file: Uint8Array, alt: string | null, user: string | null = 'alice', store = 's1'): Request {
    const fd = new FormData();
    fd.set('file', new File([file as Uint8Array<ArrayBuffer>], 'photo.jpg', { type: 'image/jpeg' }));
    if (alt !== null) fd.set('alt', alt);
    return new Request(`http://studio.test/api/stores/${store}/media`, {
      method: 'POST', body: fd, headers: user ? { 'x-test-user': user } : {},
    });
  }

  test('POST, GET, DELETE round trip', async () => {
    const { media } = setup();
    const h = route(media);
    const res = await h(post(jpeg(10, 10, { exif: ascii('GPSLatitude') }), 'A bowl'));
    expect(res!.status).toBe(201);
    const { media: m } = (await res!.json()) as { media: { id: string; alt: string } };
    expect(m.alt).toBe('A bowl');
    const list = await h(new Request('http://studio.test/api/stores/s1/media', { headers: { 'x-test-user': 'alice' } }));
    expect(((await list!.json()) as { media: unknown[] }).media.length).toBe(1);
    const del = await h(new Request(`http://studio.test/api/stores/s1/media/${m.id}`, { method: 'DELETE', headers: { 'x-test-user': 'alice' } }));
    expect(del!.status).toBe(204);
  });

  test('auth failures map to 401/403 and nothing is stored', async () => {
    const { media } = setup();
    const h = route(media);
    expect((await h(post(jpeg(10, 10), 'x', null)))!.status).toBe(401);
    expect((await h(post(jpeg(10, 10), 'x', 'alice', 's2')))!.status).toBe(403);
    expect(await media.list('s1')).toEqual([]);
  });

  test('validation errors carry codes', async () => {
    const { media } = setup();
    const h = route(media);
    const noAlt = await h(post(jpeg(10, 10), null));
    expect(noAlt!.status).toBe(400);
    expect(((await noAlt!.json()) as { code: string }).code).toBe('alt_required');
    const svg = await h(post(ascii('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'logo'));
    expect(svg!.status).toBe(415);
    expect(((await svg!.json()) as { code: string }).code).toBe('svg_rejected');
  });

  test('oversized bodies are refused before parsing', async () => {
    const { media } = setup();
    const h = route(media, 1000);
    const big = cat(jpeg(10, 10), new Uint8Array(200_000));
    const res = await h(post(big, 'x'));
    expect(res!.status).toBe(413);
    const declared = await h(new Request('http://studio.test/api/stores/s1/media', {
      method: 'POST', body: 'x', headers: { 'x-test-user': 'alice', 'content-type': 'multipart/form-data; boundary=z', 'content-length': '99999999' },
    }));
    expect(declared!.status).toBe(413);
  });

  test('other paths are not handled', async () => {
    const { media } = setup();
    expect(await route(media)(new Request('http://studio.test/api/other'))).toBeNull();
  });
});

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalDiskStorage, SqliteMediaService, inspectImage } from '@yourwei/media';
import { createMediaCdnHandler, DEFAULT_TEMPLATES_DIR, encodePngRgb, parseRange, renderPlaceholderPng } from '../src/index.js';

const dirs: string[] = [];
const services: SqliteMediaService[] = [];
afterEach(() => {
  for (const s of services.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'yourwei-cdn-'));
  dirs.push(dir);
  const storage = new LocalDiskStorage(join(dir, 'blobs'));
  const media = new SqliteMediaService({ db: join(dir, 'db.sqlite'), storage });
  services.push(media);
  const rgb = new Uint8Array(300 * 200 * 3);
  for (let i = 0; i < rgb.length; i++) rgb[i] = (i * 7919) & 0xff; // noisy, so the PNG is large-ish
  const bytes = encodePngRgb(300, 200, rgb);
  const m = await media.upload('store_a', { bytes, filename: 'p.png', alt: 'noise' }, 'u');
  const handler = createMediaCdnHandler({ media, storage });
  const stored = (await storage.get(`m/store_a/${m.id}.png`))!.bytes;
  return { media, storage, handler, m, stored };
}

const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
  new Request(`https://cdn.yourwei.store${path}`, { method, headers });

describe('media CDN', () => {
  test('serves uploaded media with security and cache headers', async () => {
    const { handler, m, stored } = await setup();
    const res = await handler(get(`/m/store_a/${m.id}.png`));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('etag')).toBe(`"${m.id}"`);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'");
    expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(new Uint8Array(await res.arrayBuffer()) as Uint8Array).toEqual(stored);
  });

  test('HEAD has headers and no body', async () => {
    const { handler, m, stored } = await setup();
    const res = await handler(get(`/m/store_a/${m.id}.png`, {}, 'HEAD'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe(String(stored.length));
    expect((await res.arrayBuffer()).byteLength).toBe(0);
  });

  test('If-None-Match gives 304', async () => {
    const { handler, m } = await setup();
    const res = await handler(get(`/m/store_a/${m.id}.png`, { 'if-none-match': `W/"x", "${m.id}"` }));
    expect(res.status).toBe(304);
    expect(res.headers.get('etag')).toBe(`"${m.id}"`);
    expect(await res.text()).toBe('');
  });

  test('range requests', async () => {
    const { handler, m, stored } = await setup();
    const r1 = await handler(get(`/m/store_a/${m.id}.png`, { range: 'bytes=0-99' }));
    expect(r1.status).toBe(206);
    expect(r1.headers.get('content-range')).toBe(`bytes 0-99/${stored.length}`);
    expect(new Uint8Array(await r1.arrayBuffer()) as Uint8Array).toEqual(stored.subarray(0, 100));
    const r2 = await handler(get(`/m/store_a/${m.id}.png`, { range: 'bytes=-10' }));
    expect(new Uint8Array(await r2.arrayBuffer()) as Uint8Array).toEqual(stored.subarray(stored.length - 10));
    const r3 = await handler(get(`/m/store_a/${m.id}.png`, { range: `bytes=${stored.length}-` }));
    expect(r3.status).toBe(416);
    expect(r3.headers.get('content-range')).toBe(`bytes */${stored.length}`);
    const r4 = await handler(get(`/m/store_a/${m.id}.png`, { range: 'bytes=10-20', 'if-range': '"stale"' }));
    expect(r4.status).toBe(200);
    expect(parseRange('bytes=0-1,5-6', 10)).toBeNull();
  });

  test('404 for wrong store, wrong extension, deleted media, traversal and unknown paths', async () => {
    const { handler, media, m } = await setup();
    for (const p of [
      `/m/store_b/${m.id}.png`, `/m/store_a/${m.id}.jpg`, `/m/store_a/${m.id}.svg`, '/m/store_a/../../db.sqlite',
      '/m/store_a/%2e%2e%2fdb.sqlite', '/', '/favicon.ico', '/templates/../src/cdn.ts', '/templates/%2e%2e/x.jpg',
      '/templates/artisan_atelier/nope.jpg', '/templates/',
    ]) {
      const res = await handler(get(p));
      expect(res.status).toBe(404);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    }
    await media.remove('store_a', m.id);
    expect((await handler(get(`/m/store_a/${m.id}.png`))).status).toBe(404);
    expect((await handler(get(`/m/store_a/${m.id}.png`, {}, 'POST'))).status).toBe(405);
  });
});

describe('template placeholders', () => {
  const urls = [...readFileSync(join(import.meta.dir, '../../../packages/site-builder/src/templates.ts'), 'utf8')
    .matchAll(/\$\{CDN\}\/([A-Za-z0-9_./-]+)/g)].map((m) => m[1]!);

  test('every template image URL is served as a real image', async () => {
    const { handler } = await setup();
    expect(urls.length).toBeGreaterThan(0);
    for (const rel of urls) {
      const res = await handler(get(`/templates/${rel}`));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      const img = inspectImage(new Uint8Array(await res.arrayBuffer()));
      expect(img.width).toBeGreaterThan(0);
    }
  });

  test('placeholders are labelled PNGs that pass our own validator', () => {
    const png = renderPlaceholderPng(320, 200, ['PLACEHOLDER', 'REPLACE THIS IMAGE', 'test / hero']);
    const img = inspectImage(png);
    expect([img.mime, img.width, img.height]).toEqual(['image/png', 320, 200]);
    expect(DEFAULT_TEMPLATES_DIR).toContain('templates');
  });
});

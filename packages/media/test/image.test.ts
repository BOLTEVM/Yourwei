import { describe, expect, test } from 'bun:test';
import { MediaError, detectImageType, inspectImage } from '../src/index.js';
import { JPEG_SCAN, ascii, avif, cat, contains, gif, jpeg, png, pngChunk, webpExtended, webpLossless, webpLossy } from './fixtures.js';

function rejects(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(MediaError);
    expect((e as MediaError).code).toBe(code as MediaError['code']);
    return;
  }
  throw new Error(`expected MediaError ${code}`);
}

describe('magic-byte detection', () => {
  test('detects each format from bytes, not names', () => {
    expect(detectImageType(png(4, 3))).toBe('image/png');
    expect(detectImageType(jpeg(4, 3))).toBe('image/jpeg');
    expect(detectImageType(webpLossless(4, 3))).toBe('image/webp');
    expect(detectImageType(gif(4, 3))).toBe('image/gif');
    expect(detectImageType(avif(4, 3))).toBe('image/avif');
    expect(detectImageType(ascii('hello world'))).toBeNull();
  });
  test('rejects unknown types and empty files', () => {
    rejects(() => inspectImage(ascii('MZ\x90\0 not an image')), 'unsupported_type');
    rejects(() => inspectImage(new Uint8Array(0)), 'empty');
  });
  test('rejects SVG in all its spellings', () => {
    rejects(() => inspectImage(ascii('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), 'svg_rejected');
    rejects(() => inspectImage(ascii('﻿  <?xml version="1.0"?><svg/>')), 'svg_rejected');
    rejects(() => inspectImage(ascii('<!DOCTYPE html><html></html>')), 'svg_rejected');
  });
});

describe('polyglot rejection', () => {
  test('PNG with script in a text chunk', () => {
    rejects(() => inspectImage(png(4, 4, [pngChunk('tEXt', ascii('Comment\0<svg onload=alert(1)>'))])), 'polyglot');
  });
  test('GIF with HTML appended after the trailer', () => {
    rejects(() => inspectImage(gif(4, 4, { trailing: ascii('<html><body>hi</body></html>') })), 'polyglot');
  });
  test('JPEG with <script anywhere', () => {
    rejects(() => inspectImage(jpeg(4, 4, { comment: '*/=1;<script>alert(1)</script>' })), 'polyglot');
  });
  test('harmless trailing bytes are dropped, not served', () => {
    const out = inspectImage(png(4, 4, [], new Uint8Array([1, 2, 3, 4])));
    expect(out.removed).toContain('4 trailing bytes');
    expect(contains(out.bytes, ascii('IEND'))).toBe(true);
    expect(out.bytes.subarray(out.bytes.length - 8, out.bytes.length - 4)).toEqual(ascii('IEND'));
  });
});

describe('dimension parsing', () => {
  test.each([
    ['png', png(640, 480)],
    ['jpeg', jpeg(640, 480)],
    ['webp lossy', webpLossy(640, 480)],
    ['webp lossless', webpLossless(640, 480)],
    ['webp extended', webpExtended(640, 480)],
    ['gif', gif(640, 480)],
    ['avif', avif(640, 480)],
  ])('%s', (_name, bytes) => {
    const out = inspectImage(bytes);
    expect(out.width).toBe(640);
    expect(out.height).toBe(480);
  });
});

describe('size limits', () => {
  test('rejects a side over 12000px', () => {
    rejects(() => inspectImage(png(12001, 10)), 'dimensions_too_large');
    rejects(() => inspectImage(jpeg(10, 12001)), 'dimensions_too_large');
  });
  test('rejects decompression bombs (> 50M pixels)', () => {
    rejects(() => inspectImage(png(10000, 10000)), 'decompression_bomb');
    rejects(() => inspectImage(webpExtended(8000, 8000)), 'decompression_bomb');
    rejects(() => inspectImage(avif(9000, 9000)), 'decompression_bomb');
  });
  test('rejects an animated GIF whose frames decode past the total budget', () => {
    const frames = Array.from({ length: 30 }, () => ({ w: 7000, h: 7000 }));
    rejects(() => inspectImage(gif(7000, 7000, { frames })), 'decompression_bomb');
  });
  test('rejects a GIF frame larger than its limits even with a tiny canvas', () => {
    rejects(() => inspectImage(gif(1, 1, { frames: [{ w: 13000, h: 1 }] })), 'dimensions_too_large');
  });
});

describe('metadata stripping', () => {
  const GPS = ascii('GPSLatitude=35.0116N;GPSLongitude=135.7681E');

  test('JPEG: APP1 Exif/XMP and comments removed, scan data intact', () => {
    const input = jpeg(32, 16, { exif: GPS, xmp: ascii('<x:xmpmeta>secret</x:xmpmeta>'), comment: 'shot at home' });
    expect(contains(input, 'GPSLatitude')).toBe(true);
    const out = inspectImage(input);
    expect(contains(out.bytes, 'GPSLatitude')).toBe(false);
    expect(contains(out.bytes, 'GPSLongitude')).toBe(false);
    expect(contains(out.bytes, 'xmpmeta')).toBe(false);
    expect(contains(out.bytes, 'shot at home')).toBe(false);
    expect(contains(out.bytes, 'JFIF')).toBe(true);
    // image data: SOF + the exact entropy-coded bytes + EOI
    expect(contains(out.bytes, JPEG_SCAN)).toBe(true);
    expect(Array.from(out.bytes.subarray(0, 2))).toEqual([0xff, 0xd8]);
    expect(Array.from(out.bytes.subarray(-2))).toEqual([0xff, 0xd9]);
    expect(out.removed).toEqual(['APP1 Exif', 'APP1 XMP', 'COM comment']);
    expect(out.width).toBe(32);
    // stripping is idempotent
    expect(inspectImage(out.bytes).bytes).toEqual(out.bytes);
  });

  test('JPEG: MPF-style data after EOI is dropped', () => {
    const out = inspectImage(jpeg(8, 8, { trailing: cat([0xff, 0xd8], ascii('Exif GPSLatitude'), [0xff, 0xd9]) }));
    expect(contains(out.bytes, 'GPSLatitude')).toBe(false);
  });

  test('PNG: tEXt/iTXt/zTXt/eXIf/tIME dropped, other chunks kept', () => {
    const input = png(8, 8, [
      pngChunk('tEXt', ascii('Author\0Jane')),
      pngChunk('iTXt', ascii('XML:com.adobe.xmp\0\0\0\0\0GPS')),
      pngChunk('zTXt', ascii('x\0\0abc')),
      pngChunk('eXIf', cat(ascii('MM\0*'), GPS)),
      pngChunk('tIME', new Uint8Array(7)),
      pngChunk('gAMA', new Uint8Array([0, 0, 0xb1, 0x8f])),
    ]);
    const out = inspectImage(input);
    for (const s of ['tEXt', 'iTXt', 'zTXt', 'eXIf', 'tIME', 'GPSLatitude', 'Jane']) expect(contains(out.bytes, s)).toBe(false);
    expect(contains(out.bytes, 'gAMA')).toBe(true);
    expect(contains(out.bytes, 'IDAT')).toBe(true);
  });

  test('WebP: EXIF chunk dropped, VP8X flag cleared, RIFF size rewritten', () => {
    const out = inspectImage(webpExtended(16, 16, GPS));
    expect(contains(out.bytes, 'GPSLatitude')).toBe(false);
    expect(contains(out.bytes, 'EXIF')).toBe(false);
    expect(out.bytes[20]! & 0x08).toBe(0);
    const riffSize = out.bytes[4]! | (out.bytes[5]! << 8) | (out.bytes[6]! << 16) | (out.bytes[7]! << 24);
    expect(riffSize).toBe(out.bytes.length - 8);
  });

  test('GIF: comment extension dropped', () => {
    const out = inspectImage(gif(4, 4, { comment: 'taken at 35.01N' }));
    expect(contains(out.bytes, 'taken at')).toBe(false);
    expect(out.bytes[out.bytes.length - 1]).toBe(0x3b);
  });

  test('AVIF with an Exif item is refused rather than stored with GPS', () => {
    rejects(() => inspectImage(avif(16, 16, { exifItem: true })), 'metadata_not_strippable');
  });

  test('truncated files are corrupt', () => {
    const j = jpeg(8, 8);
    rejects(() => inspectImage(j.subarray(0, j.length - 4)), 'corrupt');
    const p = png(8, 8);
    rejects(() => inspectImage(p.subarray(0, 40)), 'corrupt');
  });
});

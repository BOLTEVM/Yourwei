import { deflateSync } from 'node:zlib';

/** Hand-built, structurally valid image fixtures for tests. */

const enc = new TextEncoder();
export const ascii = (s: string): Uint8Array => enc.encode(s);

export function cat(...parts: (Uint8Array | number[])[]): Uint8Array {
  const arrs = parts.map((p) => (p instanceof Uint8Array ? p : new Uint8Array(p)));
  const out = new Uint8Array(arrs.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of arrs) { out.set(p, o); o += p.length; }
  return out;
}
const be16 = (v: number) => [(v >>> 8) & 0xff, v & 0xff];
const be32 = (v: number) => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
const le16 = (v: number) => [v & 0xff, (v >>> 8) & 0xff];
const le24 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff];
const le32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];

const CRC = (() => {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t.push(c >>> 0);
  }
  return t;
})();
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const td = cat(ascii(type), data);
  return cat(be32(data.length), td, be32(crc32(td)));
}

export function png(width: number, height: number, extra: Uint8Array[] = [], trailing?: Uint8Array): Uint8Array {
  const ihdr = cat(be32(width), be32(height), [8, 2, 0, 0, 0]);
  const rowLen = Math.min(width, 64) * 3 + 1;
  const raw = new Uint8Array(rowLen * Math.min(height, 64)).fill(0x80);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    ...extra,
    pngChunk('IDAT', new Uint8Array(deflateSync(raw))),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  if (trailing) parts.push(trailing);
  return cat(...parts);
}

function seg(marker: number, payload: Uint8Array): Uint8Array {
  return cat([0xff, marker], be16(payload.length + 2), payload);
}

/** Entropy-coded bytes including a stuffed FF00 and an RST marker, to prove the scan is copied intact. */
export const JPEG_SCAN = new Uint8Array([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78, 0x9a, 0xbc]);

export function jpeg(width: number, height: number, opts: { exif?: Uint8Array; xmp?: Uint8Array; comment?: string; trailing?: Uint8Array } = {}): Uint8Array {
  const parts: Uint8Array[] = [new Uint8Array([0xff, 0xd8])];
  parts.push(seg(0xe0, cat(ascii('JFIF\0'), [1, 1, 0, 0, 1, 0, 1, 0, 0])));
  if (opts.exif) parts.push(seg(0xe1, cat(ascii('Exif\0\0'), opts.exif)));
  if (opts.xmp) parts.push(seg(0xe1, cat(ascii('http://ns.adobe.com/xap/1.0/\0'), opts.xmp)));
  if (opts.comment) parts.push(seg(0xfe, ascii(opts.comment)));
  parts.push(seg(0xdb, new Uint8Array(65)));
  parts.push(seg(0xc0, cat([8], be16(height), be16(width), [1, 1, 0x11, 0])));
  parts.push(seg(0xc4, new Uint8Array(20)));
  parts.push(seg(0xda, new Uint8Array([1, 1, 0, 0, 63, 0])));
  parts.push(JPEG_SCAN, new Uint8Array([0xff, 0xd9]));
  if (opts.trailing) parts.push(opts.trailing);
  return cat(...parts);
}

function riff(chunks: Uint8Array[]): Uint8Array {
  const body = cat(ascii('WEBP'), ...chunks);
  return cat(ascii('RIFF'), le32(body.length), body);
}
function webpChunk(fourcc: string, data: Uint8Array): Uint8Array {
  return cat(ascii(fourcc), le32(data.length), data, data.length & 1 ? [0] : []);
}
export function webpLossless(width: number, height: number): Uint8Array {
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  return riff([webpChunk('VP8L', cat([0x2f], le32(bits >>> 0), [0, 0, 0]))]);
}
export function webpLossy(width: number, height: number): Uint8Array {
  return riff([webpChunk('VP8 ', cat([0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a], le16(width), le16(height), new Uint8Array(10)))]);
}
export function webpExtended(width: number, height: number, exif?: Uint8Array): Uint8Array {
  const flags = exif ? 0x08 : 0;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  return riff([
    webpChunk('VP8X', cat([flags, 0, 0, 0], le24(width - 1), le24(height - 1))),
    webpChunk('VP8L', cat([0x2f], le32(bits >>> 0), [0, 0, 0])),
    ...(exif ? [webpChunk('EXIF', exif)] : []),
  ]);
}

export function gif(width: number, height: number, opts: { frames?: { w: number; h: number }[]; comment?: string; trailing?: Uint8Array } = {}): Uint8Array {
  const parts: Uint8Array[] = [ascii('GIF89a'), new Uint8Array([...le16(width), ...le16(height), 0x80, 0, 0]), new Uint8Array(6)];
  if (opts.comment) parts.push(cat([0x21, 0xfe, opts.comment.length], ascii(opts.comment), [0]));
  for (const f of opts.frames ?? [{ w: width, h: height }]) {
    parts.push(cat([0x2c, 0, 0, 0, 0], le16(f.w), le16(f.h), [0, 2, 2, 0x4c, 0x01, 0]));
  }
  parts.push(new Uint8Array([0x3b]));
  if (opts.trailing) parts.push(opts.trailing);
  return cat(...parts);
}

function box(type: string, ...body: Uint8Array[]): Uint8Array {
  const b = cat(...body);
  return cat(be32(b.length + 8), ascii(type), b);
}
export function avif(width: number, height: number, opts: { exifItem?: boolean } = {}): Uint8Array {
  const ispe = box('ispe', new Uint8Array(4), new Uint8Array(be32(width)), new Uint8Array(be32(height)));
  const infe = (id: number, type: string) => box('infe', new Uint8Array([2, 0, 0, 0]), new Uint8Array(be16(id)), new Uint8Array([0, 0]), ascii(type), new Uint8Array([0]));
  const iinf = box('iinf', new Uint8Array([0, 0, 0, 0]), new Uint8Array(be16(opts.exifItem ? 2 : 1)), infe(1, 'av01'), ...(opts.exifItem ? [infe(2, 'Exif')] : []));
  const meta = box('meta', new Uint8Array(4), iinf, box('iprp', box('ipco', ispe)));
  return cat(box('ftyp', ascii('avif'), new Uint8Array(4), ascii('mif1'), ascii('avif')), meta, box('mdat', new Uint8Array(16)));
}

export function contains(hay: Uint8Array, needle: Uint8Array | string): boolean {
  const n = typeof needle === 'string' ? ascii(needle) : needle;
  outer: for (let i = 0; i + n.length <= hay.length; i++) {
    for (let k = 0; k < n.length; k++) if (hay[i + k] !== n[k]) continue outer;
    return true;
  }
  return false;
}

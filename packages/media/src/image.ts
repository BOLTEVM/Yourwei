import { MediaError } from './errors.js';

/**
 * Image inspection and lossless metadata stripping.
 *
 * Everything here works on raw bytes: the type comes from MAGIC BYTES (never
 * the filename or the client's Content-Type), dimensions come from the format
 * headers, and metadata is removed by walking the container structure and
 * copying the parts that are kept. Pixels are never decoded or re-encoded.
 *
 * What this deliberately does NOT do: resizing, transcoding or thumbnailing.
 * That needs a real image codec (sharp/libvips or an image service), which is
 * not a dependency of this repo. Consequence: there is one stored rendition per
 * upload, so responsive `srcset` variants are unavailable. Tracked as a
 * follow-up, not faked.
 *
 * SVG is rejected outright. An SVG is an XML document that can carry
 * <script>, event-handler attributes, <foreignObject> HTML and external
 * references; served from our CDN origin, or inlined by a template, it becomes
 * stored XSS. Sanitising SVG safely is a project of its own, so we don't accept
 * it at all.
 */

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | 'image/avif';
export type ImageExt = 'png' | 'jpg' | 'webp' | 'gif' | 'avif';

export const EXT_FOR_MIME: Readonly<Record<ImageMime, ImageExt>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

export const MIME_FOR_EXT: Readonly<Record<ImageExt, ImageMime>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
};

export interface ImageLimits {
  /** Largest accepted width or height, in pixels. Default 12000. */
  maxSide: number;
  /** Largest accepted width*height of the canvas. Default 50M (decompression-bomb guard). */
  maxPixels: number;
  /** Largest accepted sum of decoded pixels over all animation frames. Default 4 * maxPixels. */
  maxTotalFramePixels: number;
}

export const DEFAULT_IMAGE_LIMITS: Readonly<ImageLimits> = {
  maxSide: 12_000,
  maxPixels: 50_000_000,
  maxTotalFramePixels: 200_000_000,
};

export interface SanitizedImage {
  mime: ImageMime;
  ext: ImageExt;
  width: number;
  height: number;
  /** Animation frames (1 for still images; unknown frame counts report 1). */
  frames: number;
  /** The bytes to store: metadata removed, trailing data dropped. */
  bytes: Uint8Array;
  /** Human-readable names of what was removed (e.g. "APP1 Exif", "tEXt"). */
  removed: string[];
}

// ---------------------------------------------------------------------------
// byte helpers (strict: reading past the end is a corrupt file, not a zero)

function corrupt(what: string): never {
  throw new MediaError('corrupt', `Corrupt or truncated image: ${what}`);
}
function u8(b: Uint8Array, i: number): number {
  const v = b[i];
  if (v === undefined) corrupt(`unexpected end of data at byte ${i}`);
  return v;
}
function be16(b: Uint8Array, i: number): number { return (u8(b, i) << 8) | u8(b, i + 1); }
function be32(b: Uint8Array, i: number): number { return ((u8(b, i) << 24) >>> 0) + ((u8(b, i + 1) << 16) | (u8(b, i + 2) << 8) | u8(b, i + 3)); }
function le16(b: Uint8Array, i: number): number { return u8(b, i) | (u8(b, i + 1) << 8); }
function le24(b: Uint8Array, i: number): number { return u8(b, i) | (u8(b, i + 1) << 8) | (u8(b, i + 2) << 16); }
function le32(b: Uint8Array, i: number): number { return (le24(b, i) + ((u8(b, i + 3) << 24) >>> 0)) >>> 0; }
function ascii(b: Uint8Array, i: number, n: number): string {
  let s = '';
  for (let k = 0; k < n; k++) s += String.fromCharCode(u8(b, i + k));
  return s;
}
function startsWith(b: Uint8Array, sig: readonly number[], at = 0): boolean {
  if (b.length < at + sig.length) return false;
  for (let k = 0; k < sig.length; k++) if (b[at + k] !== sig[k]) return false;
  return true;
}
function startsWithAscii(b: Uint8Array, s: string, at = 0): boolean {
  if (b.length < at + s.length) return false;
  for (let k = 0; k < s.length; k++) if (b[at + k] !== s.charCodeAt(k)) return false;
  return true;
}
function concat(parts: readonly Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function le32Bytes(v: number): Uint8Array {
  return new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
}

// ---------------------------------------------------------------------------
// polyglot scanning

/**
 * Markers that only make sense in an HTML/script document. Long patterns are
 * safe to search for across the whole file: a random 7+ byte case-insensitive
 * match inside compressed pixel data is ~1e-8 likely even at 10MB.
 */
const WHOLE_FILE_PATTERNS = ['<script', '<iframe', '<!doctype', '<?php', '<object', 'javascript:'];
/**
 * Shorter markers are only searched in regions that carry no pixel data
 * (metadata segments, comments, trailing bytes), where a match is never an
 * accident.
 */
const METADATA_PATTERNS = [...WHOLE_FILE_PATTERNS, '<svg', '<html', '<body', '<embed', '<?xml-stylesheet', 'onload=', 'onerror='];

function lower(c: number): number { return c >= 0x41 && c <= 0x5a ? c | 0x20 : c; }

function findPattern(b: Uint8Array, patterns: readonly string[]): string | null {
  const codes = patterns.map((p) => Array.from(p, (ch) => ch.charCodeAt(0)));
  const n = b.length;
  for (let i = 0; i < n; i++) {
    const c = lower(b[i]!);
    if (c !== 0x3c /* < */ && c !== 0x6a /* j */ && c !== 0x6f /* o */) continue;
    for (let p = 0; p < codes.length; p++) {
      const pat = codes[p]!;
      if (pat[0] !== c || i + pat.length > n) continue;
      let k = 1;
      while (k < pat.length && lower(b[i + k]!) === pat[k]) k++;
      if (k === pat.length) return patterns[p]!;
    }
  }
  return null;
}

function rejectIfScripty(region: Uint8Array, where: string): void {
  const hit = findPattern(region, METADATA_PATTERNS);
  if (hit) {
    throw new MediaError('polyglot', `Rejected: ${where} contains "${hit}", which looks like an HTML/script polyglot`);
  }
}

// ---------------------------------------------------------------------------
// detection

export function detectImageType(b: Uint8Array): ImageMime | null {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWithAscii(b, 'RIFF') && startsWithAscii(b, 'WEBP', 8)) return 'image/webp';
  if (startsWithAscii(b, 'GIF87a') || startsWithAscii(b, 'GIF89a')) return 'image/gif';
  if (startsWithAscii(b, 'ftyp', 4) && isAvifFtyp(b)) return 'image/avif';
  return null;
}

/** True when the bytes look like SVG/XML/HTML text (checked only after no image magic matched). */
export function looksLikeMarkup(b: Uint8Array): boolean {
  let i = 0;
  if (startsWith(b, [0xef, 0xbb, 0xbf])) i = 3; // UTF-8 BOM
  else if (startsWith(b, [0xff, 0xfe]) || startsWith(b, [0xfe, 0xff])) return true; // UTF-16 text
  while (i < b.length && (b[i] === 0x20 || b[i] === 0x09 || b[i] === 0x0a || b[i] === 0x0d)) i++;
  if (b[i] === 0x3c) return true;
  return findPattern(b.subarray(0, 4096), ['<svg']) !== null;
}

function isAvifFtyp(b: Uint8Array): boolean {
  if (b.length < 16) return false;
  const size = be32(b, 0);
  if (size < 16 || size > b.length || size > 4096) return false;
  const brands = [ascii(b, 8, 4)];
  for (let i = 16; i + 4 <= size; i += 4) brands.push(ascii(b, i, 4));
  return brands.includes('avif') || brands.includes('avis');
}

// ---------------------------------------------------------------------------
// per-format walkers

interface Parsed {
  width: number;
  height: number;
  frames: number;
  /** Sum of decoded pixels over all frames. */
  framePixels: number;
  bytes: Uint8Array;
  removed: string[];
}

const JPEG_SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/**
 * JPEG: walk the marker segments. Kept: APP0 (JFIF), APP2 only when it is an
 * ICC profile, APP14 "Adobe" (colour transform), and every non-APP segment.
 * Dropped: APP1 (Exif incl. GPS, XMP), other APPn (IPTC/Photoshop in APP13,
 * MPF, vendor blocks), COM comments, and anything after EOI (MPF appends
 * secondary images there, which carry their own Exif).
 */
export function parseJpeg(b: Uint8Array): Parsed {
  if (!startsWith(b, [0xff, 0xd8])) corrupt('missing JPEG SOI');
  const out: Uint8Array[] = [b.subarray(0, 2)];
  const removed: string[] = [];
  let i = 2;
  let width = 0;
  let height = 0;
  let sawScan = false;
  for (;;) {
    if (u8(b, i) !== 0xff) corrupt(`expected JPEG marker at byte ${i}`);
    while (u8(b, i) === 0xff) i++; // fill bytes
    const marker = u8(b, i);
    i++;
    if (marker === 0xd9) {
      out.push(new Uint8Array([0xff, 0xd9]));
      const trailing = b.subarray(i);
      if (trailing.length) {
        rejectIfScripty(trailing, 'data after the JPEG end marker');
        removed.push(`${trailing.length} trailing bytes`);
      }
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(new Uint8Array([0xff, marker]));
      continue;
    }
    const len = be16(b, i);
    if (len < 2 || i + len > b.length) corrupt('JPEG segment overruns the file');
    const payload = b.subarray(i + 2, i + len);
    let keep = true;
    if (marker >= 0xe0 && marker <= 0xef) {
      if (marker === 0xe0) keep = true;
      else if (marker === 0xe2) keep = startsWithAscii(payload, 'ICC_PROFILE\0');
      else if (marker === 0xee) keep = startsWithAscii(payload, 'Adobe');
      else keep = false;
    } else if (marker === 0xfe) {
      keep = false;
    }
    if (JPEG_SOF.has(marker)) {
      height = be16(b, i + 3);
      width = be16(b, i + 5);
    }
    if (keep) {
      out.push(new Uint8Array([0xff, marker]), b.subarray(i, i + len));
    } else {
      rejectIfScripty(payload, `JPEG ${marker === 0xfe ? 'comment' : `APP${marker - 0xe0}`} segment`);
      removed.push(jpegSegmentName(marker, payload));
    }
    i += len;
    if (marker === 0xda) {
      if (!width || !height) corrupt('JPEG scan before frame header');
      sawScan = true;
      // Entropy-coded data: 0xFF is always stuffed as FF00 here, RSTn markers
      // may appear; any other FFxx is the next marker.
      let j = i;
      for (;;) {
        if (j + 1 >= b.length) corrupt('JPEG scan data has no end marker');
        if (b[j] === 0xff) {
          const n = b[j + 1]!;
          if (n === 0x00 || (n >= 0xd0 && n <= 0xd7)) { j += 2; continue; }
          break;
        }
        j++;
      }
      out.push(b.subarray(i, j));
      i = j;
    }
  }
  if (!sawScan || !width || !height) corrupt('JPEG has no image data');
  return { width, height, frames: 1, framePixels: width * height, bytes: concat(out), removed };
}

function jpegSegmentName(marker: number, payload: Uint8Array): string {
  if (marker === 0xfe) return 'COM comment';
  const n = `APP${marker - 0xe0}`;
  if (marker === 0xe1 && startsWithAscii(payload, 'Exif\0')) return `${n} Exif`;
  if (marker === 0xe1 && startsWithAscii(payload, 'http://ns.adobe.com/xap/')) return `${n} XMP`;
  if (marker === 0xed) return `${n} IPTC/Photoshop`;
  return n;
}

/** PNG chunks removed for privacy: text (can hold anything), Exif, and the modification time. */
const PNG_DROP = new Set(['tEXt', 'iTXt', 'zTXt', 'eXIf', 'tIME']);

/** PNG: walk the chunks, drop text/Exif/time chunks and anything after IEND. */
export function parsePng(b: Uint8Array): Parsed {
  const out: Uint8Array[] = [b.subarray(0, 8)];
  const removed: string[] = [];
  let i = 8;
  let width = 0;
  let height = 0;
  let frames = 1;
  let sawIdat = false;
  let first = true;
  for (;;) {
    const len = be32(b, i);
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + len;
    if (end > b.length) corrupt(`PNG chunk ${type} overruns the file`);
    if (first) {
      if (type !== 'IHDR' || len !== 13) corrupt('PNG must start with IHDR');
      width = be32(b, i + 8);
      height = be32(b, i + 12);
      first = false;
    }
    const data = b.subarray(i + 8, i + 8 + len);
    if (type === 'IDAT') sawIdat = true;
    if (type === 'acTL') frames = Math.max(1, be32(b, i + 8));
    if (PNG_DROP.has(type)) {
      rejectIfScripty(data, `PNG ${type} chunk`);
      removed.push(type);
    } else {
      // Other ancillary chunks (lowercase first letter) are kept but scanned.
      if (type !== 'IDAT' && type !== 'fdAT') rejectIfScripty(data, `PNG ${type} chunk`);
      out.push(b.subarray(i, end));
    }
    i = end;
    if (type === 'IEND') {
      const trailing = b.subarray(i);
      if (trailing.length) {
        rejectIfScripty(trailing, 'data after the PNG IEND chunk');
        removed.push(`${trailing.length} trailing bytes`);
      }
      break;
    }
  }
  if (!sawIdat || !width || !height) corrupt('PNG has no image data');
  return { width, height, frames, framePixels: width * height * frames, bytes: concat(out), removed };
}

/**
 * GIF: walk the blocks. Comment extensions and application extensions other
 * than the animation-loop ones (NETSCAPE2.0 / ANIMEXTS1.0) are dropped; XMP in
 * GIF lives in an application extension.
 */
export function parseGif(b: Uint8Array, limits: ImageLimits): Parsed {
  const width = le16(b, 6);
  const height = le16(b, 8);
  const packed = u8(b, 10);
  const gct = packed & 0x80 ? 3 * (1 << ((packed & 7) + 1)) : 0;
  let i = 13 + gct;
  if (i > b.length) corrupt('GIF colour table overruns the file');
  const out: Uint8Array[] = [b.subarray(0, i)];
  const removed: string[] = [];
  let frames = 0;
  let framePixels = 0;
  const subBlocks = (j: number): number => {
    for (;;) {
      const n = u8(b, j);
      j += 1;
      if (n === 0) return j;
      j += n;
      if (j > b.length) corrupt('GIF sub-block overruns the file');
    }
  };
  for (;;) {
    const t = u8(b, i);
    if (t === 0x3b) {
      out.push(new Uint8Array([0x3b]));
      const trailing = b.subarray(i + 1);
      if (trailing.length) {
        rejectIfScripty(trailing, 'data after the GIF trailer');
        removed.push(`${trailing.length} trailing bytes`);
      }
      break;
    }
    if (t === 0x21) {
      const label = u8(b, i + 1);
      const end = subBlocks(i + 2);
      let keep = label === 0xf9 || label === 0x01;
      if (label === 0xff) {
        const app = u8(b, i + 2) === 11 ? ascii(b, i + 3, 11) : '';
        keep = app === 'NETSCAPE2.0' || app === 'ANIMEXTS1.0';
      }
      if (keep) out.push(b.subarray(i, end));
      else {
        rejectIfScripty(b.subarray(i, end), 'GIF extension block');
        removed.push(label === 0xfe ? 'comment extension' : 'application extension');
      }
      i = end;
      continue;
    }
    if (t === 0x2c) {
      const fw = le16(b, i + 5);
      const fh = le16(b, i + 7);
      checkSize(fw, fh, limits, 'GIF frame');
      const p = u8(b, i + 9);
      const lct = p & 0x80 ? 3 * (1 << ((p & 7) + 1)) : 0;
      const end = subBlocks(i + 10 + lct + 1);
      out.push(b.subarray(i, end));
      frames++;
      framePixels += fw * fh;
      if (framePixels > limits.maxTotalFramePixels) {
        throw new MediaError('decompression_bomb', `GIF animation decodes to more than ${limits.maxTotalFramePixels} pixels`);
      }
      i = end;
      continue;
    }
    corrupt(`unknown GIF block 0x${t.toString(16)}`);
  }
  if (!frames) corrupt('GIF has no image');
  return { width, height, frames, framePixels, bytes: concat(out), removed };
}

/** WebP: RIFF chunks. EXIF and XMP chunks are dropped and the VP8X flags updated. */
export function parseWebp(b: Uint8Array): Parsed {
  const riffEnd = 8 + le32(b, 4);
  if (riffEnd > b.length || riffEnd < 20) corrupt('WebP RIFF size overruns the file');
  const removed: string[] = [];
  const kept: Uint8Array[] = [];
  let i = 12;
  let width = 0;
  let height = 0;
  let frames = 0;
  let vp8xIndex = -1;
  let first = true;
  while (i < riffEnd) {
    const fourcc = ascii(b, i, 4);
    const size = le32(b, i + 4);
    const dataAt = i + 8;
    const next = Math.min(riffEnd, dataAt + size + (size & 1));
    if (dataAt + size > riffEnd) corrupt(`WebP chunk ${fourcc} overruns the file`);
    if (first) {
      if (fourcc === 'VP8 ') {
        if (!startsWith(b, [0x9d, 0x01, 0x2a], dataAt + 3)) corrupt('bad VP8 start code');
        width = le16(b, dataAt + 6) & 0x3fff;
        height = le16(b, dataAt + 8) & 0x3fff;
      } else if (fourcc === 'VP8L') {
        if (u8(b, dataAt) !== 0x2f) corrupt('bad VP8L signature');
        const bits = le32(b, dataAt + 1);
        width = (bits & 0x3fff) + 1;
        height = ((bits >>> 14) & 0x3fff) + 1;
      } else if (fourcc === 'VP8X') {
        width = le24(b, dataAt + 4) + 1;
        height = le24(b, dataAt + 7) + 1;
      } else {
        corrupt(`WebP starts with unexpected chunk ${fourcc}`);
      }
      first = false;
    }
    if (fourcc === 'ANMF') frames++;
    if (fourcc === 'EXIF' || fourcc === 'XMP ') {
      rejectIfScripty(b.subarray(dataAt, dataAt + size), `WebP ${fourcc.trim()} chunk`);
      removed.push(fourcc.trim());
    } else {
      if (!['VP8 ', 'VP8L', 'ALPH', 'ANMF'].includes(fourcc)) rejectIfScripty(b.subarray(dataAt, dataAt + size), `WebP ${fourcc} chunk`);
      if (fourcc === 'VP8X') vp8xIndex = kept.length;
      // Copy so the VP8X flags byte can be edited without touching the input.
      kept.push(fourcc === 'VP8X' ? b.slice(i, next) : b.subarray(i, next));
    }
    i = next;
  }
  if (!width || !height) corrupt('WebP has no image');
  if (vp8xIndex >= 0 && removed.length) {
    const chunk = kept[vp8xIndex]!;
    chunk[8] = u8(chunk, 8) & ~(0x08 | 0x04); // clear EXIF + XMP presence flags
  }
  const trailing = b.subarray(riffEnd);
  if (trailing.length) {
    rejectIfScripty(trailing, 'data after the WebP RIFF container');
    removed.push(`${trailing.length} trailing bytes`);
  }
  const body = concat(kept);
  const bytes = concat([new Uint8Array([0x52, 0x49, 0x46, 0x46]), le32Bytes(body.length + 4), new Uint8Array([0x57, 0x45, 0x42, 0x50]), body]);
  const f = Math.max(1, frames);
  return { width, height, frames: f, framePixels: width * height * f, bytes, removed };
}

/**
 * AVIF (ISOBMFF): dimensions from the `ispe` property boxes. Stripping Exif/XMP
 * from AVIF means rewriting item locations (iloc offsets), which is not done
 * here, so an AVIF that declares an Exif or XMP item is rejected with a clear
 * message instead of being stored with its GPS tags. Follow-up: strip via an
 * image service.
 */
export function parseAvif(b: Uint8Array): Parsed {
  interface Box { type: string; start: number; body: number; end: number }
  const boxes = (from: number, to: number): Box[] => {
    const list: Box[] = [];
    let i = from;
    while (i < to) {
      let size = be32(b, i);
      const type = ascii(b, i + 4, 4);
      let body = i + 8;
      if (size === 1) {
        const hi = be32(b, i + 8);
        if (hi !== 0) corrupt('AVIF box larger than 4GB');
        size = be32(b, i + 12);
        body = i + 16;
      } else if (size === 0) {
        size = to - i;
      }
      if (size < body - i || i + size > to) corrupt(`AVIF box ${type} overruns its parent`);
      list.push({ type, start: i, body, end: i + size });
      i += size;
    }
    return list;
  };
  const top = boxes(0, b.length);
  const meta = top.find((x) => x.type === 'meta');
  if (!meta) corrupt('AVIF has no meta box');
  const metaChildren = boxes(meta.body + 4, meta.end); // FullBox: skip version+flags
  let width = 0;
  let height = 0;
  const iprp = metaChildren.find((x) => x.type === 'iprp');
  const ipco = iprp ? boxes(iprp.body, iprp.end).find((x) => x.type === 'ipco') : undefined;
  if (ipco) {
    for (const p of boxes(ipco.body, ipco.end)) {
      if (p.type !== 'ispe') continue;
      const w = be32(b, p.body + 4);
      const h = be32(b, p.body + 8);
      if (w * h > width * height) { width = w; height = h; }
    }
  }
  const iinf = metaChildren.find((x) => x.type === 'iinf');
  if (iinf) {
    const version = u8(b, iinf.body);
    const entriesAt = iinf.body + 4 + (version === 0 ? 2 : 4);
    for (const infe of boxes(entriesAt, iinf.end)) {
      if (infe.type !== 'infe') continue;
      const v = u8(b, infe.body);
      if (v < 2) continue;
      const typeAt = infe.body + 4 + (v === 2 ? 2 : 4) + 2;
      const itemType = ascii(b, typeAt, 4);
      if (itemType === 'Exif' || itemType === 'mime') {
        throw new MediaError(
          'metadata_not_strippable',
          'This AVIF carries Exif/XMP metadata (which can include GPS location) and AVIF metadata cannot be removed losslessly here. Export it without metadata, or upload a JPEG/PNG/WebP.',
        );
      }
    }
  }
  if (!width || !height) corrupt('AVIF has no image size (ispe)');
  return { width, height, frames: 1, framePixels: width * height, bytes: b, removed: [] };
}

// ---------------------------------------------------------------------------

function checkSize(w: number, h: number, limits: ImageLimits, what: string): void {
  if (w <= 0 || h <= 0) corrupt(`${what} has zero size`);
  if (w > limits.maxSide || h > limits.maxSide) {
    throw new MediaError('dimensions_too_large', `${what} is ${w}x${h}; the maximum is ${limits.maxSide}px per side`);
  }
  if (w * h > limits.maxPixels) {
    throw new MediaError('decompression_bomb', `${what} is ${w}x${h} = ${w * h} pixels; the maximum is ${limits.maxPixels}`);
  }
}

/**
 * Detect, validate and sanitise an uploaded image.
 * Throws MediaError for anything that is not an acceptable image.
 */
export function inspectImage(input: Uint8Array, limits: ImageLimits = DEFAULT_IMAGE_LIMITS): SanitizedImage {
  if (input.length === 0) throw new MediaError('empty', 'The file is empty');
  const mime = detectImageType(input);
  if (!mime) {
    if (looksLikeMarkup(input)) {
      throw new MediaError('svg_rejected', 'SVG/XML/HTML files are not accepted: they can contain scripts. Upload PNG, JPEG, WebP, GIF or AVIF.');
    }
    throw new MediaError('unsupported_type', 'Unsupported file type. Upload PNG, JPEG, WebP, GIF or AVIF.');
  }
  const whole = findPattern(input, WHOLE_FILE_PATTERNS);
  if (whole) throw new MediaError('polyglot', `Rejected: the file contains "${whole}", which looks like an HTML/script polyglot`);

  let parsed: Parsed;
  switch (mime) {
    case 'image/png': parsed = parsePng(input); break;
    case 'image/jpeg': parsed = parseJpeg(input); break;
    case 'image/gif': parsed = parseGif(input, limits); break;
    case 'image/webp': parsed = parseWebp(input); break;
    case 'image/avif': parsed = parseAvif(input); break;
  }
  checkSize(parsed.width, parsed.height, limits, 'Image');
  if (parsed.framePixels > limits.maxTotalFramePixels) {
    throw new MediaError('decompression_bomb', `Animation decodes to ${parsed.framePixels} pixels; the maximum is ${limits.maxTotalFramePixels}`);
  }
  return {
    mime,
    ext: EXT_FOR_MIME[mime],
    width: parsed.width,
    height: parsed.height,
    frames: parsed.frames,
    bytes: parsed.bytes,
    removed: parsed.removed,
  };
}

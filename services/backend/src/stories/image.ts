// Upload validation and metadata stripping for page images. Pure byte-level code, no dependencies.
// Magic bytes decide the type (the declared content-type must agree). Metadata is removed at the
// container level (JPEG APPn/COM segments, PNG ancillary text/EXIF/time chunks, WebP EXIF/XMP chunks),
// so pixels are never re-encoded. A structurally broken file is rejected.
import { UPLOAD_LIMITS } from '@wonderpages/shared';

/** Largest accepted image (8 MB) and largest accepted request body (12 MB). */
export const MAX_IMAGE_BYTES = UPLOAD_LIMITS.maxImageBytes;
export const MAX_REQUEST_BYTES = UPLOAD_LIMITS.maxRequestBytes;

export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp';
export const IMAGE_EXTENSIONS: Record<ImageType, 'jpg' | 'png' | 'webp'> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export class ImageError extends Error {
  constructor(
    readonly code: 'UNSUPPORTED_IMAGE_TYPE' | 'IMAGE_TYPE_MISMATCH' | 'IMAGE_TOO_LARGE' | 'INVALID_IMAGE' | 'EMPTY_IMAGE',
    message: string,
  ) {
    super(message);
  }
}

/** The type named by the magic bytes, or undefined. */
export function detectImageType(b: Uint8Array): ImageType | undefined {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return 'image/png';
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

const ascii = (b: Uint8Array, from: number, to: number): string => String.fromCharCode(...b.subarray(from, to));
const bad = (what: string) => new ImageError('INVALID_IMAGE', `The image file is damaged or not supported (${what}).`);

// ---- JPEG -------------------------------------------------------------------------------------

const ICC = 'ICC_PROFILE\0';

/**
 * Copies a JPEG, dropping every APPn segment except JFIF (APP0), an ICC profile (APP2 "ICC_PROFILE")
 * and Adobe (APP14, needed to decode CMYK/YCCK), plus comments, and everything after EOI.
 */
export function stripJpeg(b: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  let i = 0;
  if (b[0] !== 0xff || b[1] !== 0xd8) throw bad('jpeg start');
  parts.push(b.subarray(0, 2));
  i = 2;
  let sawFrame = false;
  while (i < b.length) {
    if (b[i] !== 0xff) throw bad('jpeg marker');
    while (b[i] === 0xff && i < b.length) i++; // fill bytes
    const marker = b[i++];
    if (marker === undefined) throw bad('jpeg end');
    if (marker === 0xd9) {
      parts.push(Uint8Array.of(0xff, 0xd9));
      if (!sawFrame) throw bad('jpeg without image data');
      return concat(parts);
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      parts.push(Uint8Array.of(0xff, marker));
      continue;
    }
    if (i + 2 > b.length) throw bad('jpeg segment');
    const len = (b[i]! << 8) | b[i + 1]!;
    if (len < 2 || i + len > b.length) throw bad('jpeg segment length');
    const payload = b.subarray(i + 2, i + len);
    const seg = b.subarray(i - 2, i + len); // FF marker + length + payload
    const isApp = marker >= 0xe0 && marker <= 0xef;
    const keep =
      !isApp && marker !== 0xfe
        ? true
        : marker === 0xe0 || marker === 0xee || (marker === 0xe2 && ascii(payload, 0, Math.min(payload.length, ICC.length)) === ICC);
    if (keep) parts.push(seg);
    i += len;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) sawFrame = true;
    if (marker === 0xda) {
      // Entropy-coded data: copy until the next real marker (not stuffing 00, restart D0-D7 or fill FF).
      const start = i;
      while (i < b.length) {
        if (b[i] === 0xff) {
          const n = b[i + 1];
          if (n === undefined) throw bad('jpeg truncated');
          if (n === 0x00 || (n >= 0xd0 && n <= 0xd7) || n === 0xff) {
            i += n === 0xff ? 1 : 2;
            continue;
          }
          break;
        }
        i++;
      }
      parts.push(b.subarray(start, i));
    }
  }
  throw bad('jpeg missing end');
}

// ---- PNG --------------------------------------------------------------------------------------

/** Chunks kept: image data and what is needed to display it. Text, EXIF, time and unknown chunks are dropped. */
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'acTL', 'fcTL', 'fdAT']);

export function stripPng(b: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let i = 8;
  let sawEnd = false;
  let sawData = false;
  while (i + 12 <= b.length) {
    const len = ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;
    const type = ascii(b, i + 4, i + 8);
    const end = i + 12 + len;
    if (end > b.length) throw bad('png chunk length');
    if (PNG_KEEP.has(type)) parts.push(b.subarray(i, end));
    if (type === 'IDAT') sawData = true;
    i = end;
    if (type === 'IEND') {
      sawEnd = true;
      break;
    }
  }
  if (!sawEnd || !sawData || ascii(b, 12, 16) !== 'IHDR') throw bad('png structure');
  return concat(parts);
}

// ---- WebP -------------------------------------------------------------------------------------

export function stripWebp(b: Uint8Array): Uint8Array {
  const riffSize = (b[4]! | (b[5]! << 8) | (b[6]! << 16) | (b[7]! << 24)) >>> 0;
  const total = Math.min(b.length, riffSize + 8);
  if (riffSize + 8 > b.length || total < 20) throw bad('webp size');
  const chunks: Uint8Array[] = [];
  let i = 12;
  let sawImage = false;
  while (i + 8 <= total) {
    const type = ascii(b, i, i + 4);
    const len = (b[i + 4]! | (b[i + 5]! << 8) | (b[i + 6]! << 16) | (b[i + 7]! << 24)) >>> 0;
    const end = i + 8 + len + (len & 1);
    if (i + 8 + len > total) throw bad('webp chunk length');
    if (type === 'VP8 ' || type === 'VP8L' || type === 'ANMF') sawImage = true;
    if (type !== 'EXIF' && type !== 'XMP ') {
      const chunk = b.slice(i, Math.min(end, total));
      if (type === 'VP8X' && len >= 10) chunk[8] = chunk[8]! & ~0x0c; // clear the EXIF (0x08) and XMP (0x04) flags
      chunks.push(chunk);
    }
    i = end;
  }
  if (!sawImage) throw bad('webp without image data');
  const body = concat(chunks);
  const out = new Uint8Array(12 + body.length);
  out.set(b.subarray(0, 12));
  out.set(body, 12);
  const size = out.length - 8;
  out[4] = size & 0xff;
  out[5] = (size >>> 8) & 0xff;
  out[6] = (size >>> 16) & 0xff;
  out[7] = (size >>> 24) & 0xff;
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export interface CleanImage {
  type: ImageType;
  extension: 'jpg' | 'png' | 'webp';
  bytes: Uint8Array;
}

/**
 * Validates an upload and returns the metadata-free bytes. Order: size, magic bytes, declared type,
 * structure and stripping. Throws {@link ImageError}.
 */
export function prepareImage(bytes: Uint8Array, declaredType: string | undefined): CleanImage {
  if (bytes.length === 0) throw new ImageError('EMPTY_IMAGE', 'The image is empty.');
  if (bytes.length > MAX_IMAGE_BYTES) throw new ImageError('IMAGE_TOO_LARGE', 'The image is larger than 8 MB.');
  const type = detectImageType(bytes);
  if (!type) throw new ImageError('UNSUPPORTED_IMAGE_TYPE', 'Only JPEG, PNG and WebP images are accepted.');
  const declared = (declaredType ?? '').split(';', 1)[0]!.trim().toLowerCase();
  if (declared !== type) throw new ImageError('IMAGE_TYPE_MISMATCH', 'The image content does not match its declared type.');
  const clean = type === 'image/jpeg' ? stripJpeg(bytes) : type === 'image/png' ? stripPng(bytes) : stripWebp(bytes);
  return { type, extension: IMAGE_EXTENSIONS[type], bytes: clean };
}

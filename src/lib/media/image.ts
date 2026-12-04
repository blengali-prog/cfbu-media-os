import { createHash } from "node:crypto";
import sharp, { type Sharp } from "sharp";
import type { MeasuredImage } from "./types";

/**
 * Measures the ORIGINAL bytes of an image: real type (from magic bytes, not the file name
 * or a header), real dimensions, full decode (truncated or corrupt files throw), SHA-256 and
 * perceptual hashes. Nothing here resamples an image upward: resolution checks always use
 * the original pixel size, so an upscaled thumbnail can never pass as a full-size photo.
 */

export class MalformedImageError extends Error {
  constructor(message: string) { super(message); this.name = "MalformedImageError"; }
}

export const MIN_SIDE_DEFAULT = 1080;   // owner rule 2026-12-03; change only with owner sign-off
export const MAX_IMAGE_PIXELS = 60_000_000;
export const CROP_LEVELS = [0.95, 0.9, 0.85, 0.8, 0.75, 0.7];

export function sniffMime(b: Uint8Array): MeasuredImage["mime"] | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

/** 64-bit difference hash of a (region of a) grayscale image, as 16 hex chars. */
async function dhash(img: Sharp): Promise<string> {
  const px = await img.clone().greyscale().resize(9, 8, { fit: "fill", kernel: "lanczos3" }).raw().toBuffer();
  let bits = "";
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += px[y * 9 + x] > px[y * 9 + x + 1] ? "1" : "0";
  let hex = "";
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

export function hamming(a: string, b: string): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { d += x & 1; x >>= 1; }
  }
  return d;
}

export async function measureImage(input: Uint8Array): Promise<MeasuredImage> {
  const mime = sniffMime(input);
  if (!mime) throw new MalformedImageError("not a JPEG, PNG or WebP file");
  const buf = Buffer.from(input);
  let base: Sharp, width: number, height: number;
  try {
    base = sharp(buf, { failOn: "truncated", limitInputPixels: MAX_IMAGE_PIXELS }).rotate();
    // Full decode: a truncated or corrupt file fails here, not later in rendering.
    const { info } = await base.clone().raw().toBuffer({ resolveWithObject: true });
    width = info.width; height = info.height;
  } catch (e) {
    throw new MalformedImageError(`could not decode image: ${(e as Error).message}`);
  }
  const phash = await dhash(base);
  const cropHashes: string[] = [];
  for (const f of CROP_LEVELS) {
    const w = Math.max(16, Math.round(width * f)), h = Math.max(16, Math.round(height * f));
    cropHashes.push(await dhash(base.clone().extract({ left: Math.floor((width - w) / 2), top: Math.floor((height - h) / 2), width: w, height: h })));
  }
  return {
    mime, width, height, bytes: input.byteLength,
    sha256: createHash("sha256").update(buf).digest("hex"),
    phash, cropHashes,
  };
}

/** The shorter side must meet the brand minimum. Never measured on a resampled copy. */
export function meetsMinimum(m: Pick<MeasuredImage, "width" | "height">, minSide = MIN_SIDE_DEFAULT): boolean {
  return Math.min(m.width, m.height) >= minSide;
}

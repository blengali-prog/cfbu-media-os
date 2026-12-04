import { hamming } from "./image";
import type { MeasuredImage } from "./types";

/**
 * Duplicate detection. Exact copies match on SHA-256. Resized copies match on the full-frame
 * dHash. Cropped copies match when one image's full frame is close to a centered crop of the
 * other (both directions are checked), which also catches crop + resize together.
 */

export const NEAR_DUP_DISTANCE = 10;   // full frame vs full frame (resize, recompression)
export const CROP_DUP_DISTANCE = 8;    // full frame vs a crop variant: stricter, fewer false matches

export interface DuplicateMatch { kind: "exact" | "resized" | "cropped"; distance: number }

export function compareImages(a: Pick<MeasuredImage, "sha256" | "phash" | "cropHashes">,
                              b: Pick<MeasuredImage, "sha256" | "phash" | "cropHashes">): DuplicateMatch | null {
  if (a.sha256 === b.sha256) return { kind: "exact", distance: 0 };
  const full = hamming(a.phash, b.phash);
  if (full <= NEAR_DUP_DISTANCE) return { kind: "resized", distance: full };
  let best = Infinity;
  for (const c of b.cropHashes) best = Math.min(best, hamming(a.phash, c));
  for (const c of a.cropHashes) best = Math.min(best, hamming(b.phash, c));
  return best <= CROP_DUP_DISTANCE ? { kind: "cropped", distance: best } : null;
}

export function findDuplicate<T extends { id: string; measured?: MeasuredImage }>(
  candidate: { measured?: MeasuredImage }, pool: T[],
): { id: string; match: DuplicateMatch } | null {
  if (!candidate.measured) return null;
  for (const other of pool) {
    if (!other.measured) continue;
    const m = compareImages(candidate.measured, other.measured);
    if (m) return { id: other.id, match: m };
  }
  return null;
}

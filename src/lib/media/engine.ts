import { findDuplicate } from "./deduplication";
import { measureImage, MalformedImageError } from "./image";
import { assessLicense } from "./licensing";
import { assessCandidate } from "./scoring";
import type { Verifier } from "./verification";
import type { AssetCandidate, Assessment, MediaRequest, MeasuredImage } from "./types";

/**
 * Evaluate candidates for one slot: rights first (no bytes are fetched or verified for an
 * asset we could never publish), then measure the original bytes, dedupe against assets
 * already in this post and the brand's recent posts, then visual verification, then score.
 */

export interface EvaluateDeps {
  /** Original bytes for a licensed candidate (storage download, or the file Sami supplied). */
  loadBytes: (c: AssetCandidate) => Promise<Uint8Array>;
  verifier?: Verifier;
  /** Already chosen for this post or used recently by the brand. */
  existing: { id: string; measured?: MeasuredImage }[];
  minSide?: number;
  now?: Date;
}

export interface Evaluated { candidate: AssetCandidate; assessment: Assessment; error?: string }

export async function evaluateCandidates(req: MediaRequest, candidates: AssetCandidate[], deps: EvaluateDeps): Promise<Evaluated[]> {
  const out: Evaluated[] = [];
  for (const c0 of candidates) {
    let c = c0;
    const lic = assessLicense(c, deps.now);
    if (!lic.ok) {   // not eligible: score without spending on downloads or model calls
      out.push({ candidate: c, assessment: assessCandidate(c, undefined, { request: req, minSide: deps.minSide, now: deps.now }) });
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await deps.loadBytes(c);
      c = { ...c, measured: await measureImage(bytes) };
    } catch (e) {
      const msg = e instanceof MalformedImageError ? `malformed image: ${e.message}` : `could not load original: ${(e as Error).message}`;
      out.push({ candidate: c, assessment: { ...assessCandidate(c, undefined, { request: req, minSide: deps.minSide, now: deps.now }), tier: "rejected" }, error: msg });
      continue;
    }
    const dup = findDuplicate(c, deps.existing);
    const v = deps.verifier && !dup
      ? await deps.verifier.verify({ bytes, mime: c.measured!.mime, request: req, candidate: c })
      : undefined;
    out.push({ candidate: c, assessment: assessCandidate(c, v, { request: req, minSide: deps.minSide, duplicateOf: dup?.id ?? null, now: deps.now }) });
  }
  return out;
}

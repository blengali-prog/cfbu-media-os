import { DISCOVERY_ONLY, type AssetCandidate, type Blocker } from "./types";

/**
 * Rights verification. A search hit is a lead, not a license. A candidate is eligible for
 * publication only when it carries license evidence from a provider that can grant rights:
 * status "licensed", who grants it, a reference that proves it, a credit line, and no expiry
 * in the past. Discovery-only providers (ESPN, Apify, generic web search) never qualify,
 * whatever their metadata says: the same image must be re-sourced from a licensor.
 */

export interface LicenseCheck { ok: boolean; blockers: Blocker[]; reasons: string[] }

export function assessLicense(c: AssetCandidate, now = new Date()): LicenseCheck {
  const reasons: string[] = [];
  const blockers = new Set<Blocker>();
  const l = c.license;

  if (DISCOVERY_ONLY.has(c.provider)) {
    blockers.add("DISCOVERY_ONLY_SOURCE");
    reasons.push(`${c.provider} results are discovery-only; license the image from its owner before use`);
  }
  if (l.status !== "licensed") {
    blockers.add("UNVERIFIED_LICENSE");
    reasons.push(`license status is ${l.status}`);
  }
  if (!l.source) { blockers.add("UNVERIFIED_LICENSE"); reasons.push("no licensor recorded"); }
  if (!l.reference && c.provider !== "owned") { blockers.add("UNVERIFIED_LICENSE"); reasons.push("no license reference (order, image id or permission)"); }
  if (!l.attribution && c.provider !== "owned") { blockers.add("UNVERIFIED_LICENSE"); reasons.push("no credit line"); }
  if (l.expiresAt && new Date(l.expiresAt).getTime() < now.getTime()) {
    blockers.add("UNVERIFIED_LICENSE"); reasons.push(`license expired ${l.expiresAt}`);
  }
  return { ok: blockers.size === 0, blockers: [...blockers], reasons };
}

/** The license JSON stored on public.assets (matches the 0002/0005 database checks). */
export function toAssetLicense(c: AssetCandidate) {
  const l = c.license;
  return {
    status: l.status, source: l.source ?? null, reference: l.reference ?? null, granted_by: l.grantedBy ?? null,
    evidence_url: l.evidenceUrl ?? null, expires_at: l.expiresAt ?? null, attribution: l.attribution ?? null,
  };
}

import { assertBudget, recordSpend } from "../budget";
import type { Sql } from "../publishing/sql-store";
import { NotConfiguredError, type MediaProvider } from "./providers";
import type { AssetCandidate, MediaRequest, ProviderId } from "./types";

/**
 * Asset discovery across providers in priority order. Stops early once enough licensed,
 * non-discovery candidates are found, so paid discovery runs only when the library and
 * Imagn come up short. Paid providers are budget-checked before every call.
 */

export const PROVIDER_PRIORITY: ProviderId[] = ["library", "imagn", "official", "team-supplied", "owned", "espn", "apify", "web"];

export interface DiscoveryResult {
  candidates: AssetCandidate[];
  skipped: { provider: ProviderId; reason: string }[];
}

export async function discoverAssets(
  req: MediaRequest, providers: MediaProvider[],
  opts: { want: number; perProvider?: number; budget?: { sql: Sql; brandId: string } } ,
): Promise<DiscoveryResult> {
  const ordered = [...providers].sort((a, b) => PROVIDER_PRIORITY.indexOf(a.id) - PROVIDER_PRIORITY.indexOf(b.id));
  const out: AssetCandidate[] = [];
  const seen = new Set<string>();
  const skipped: DiscoveryResult["skipped"] = [];
  const usable = () => out.filter((c) => c.license.status === "licensed").length;

  for (const p of ordered) {
    if (p.discoveryOnly && usable() >= opts.want) { skipped.push({ provider: p.id, reason: "enough licensed candidates already" }); continue; }
    try {
      if (p.costMicros > 0 && opts.budget) await assertBudget(opts.budget.sql, opts.budget.brandId, p.costMicros);
      const found = await p.search(req, opts.perProvider ?? 20);
      if (p.costMicros > 0 && opts.budget) await recordSpend(opts.budget.sql, opts.budget.brandId, "search", p.costMicros, undefined, `${p.id} media search`);
      for (const c of found) {
        const key = c.sourceUrl ?? c.previewUrl ?? c.id;
        if (seen.has(key) || seen.has(c.id)) continue;
        seen.add(key); seen.add(c.id);
        out.push(p.discoveryOnly ? { ...c, license: { status: "unknown" } } : c);
      }
    } catch (e) {
      if (e instanceof NotConfiguredError) { skipped.push({ provider: p.id, reason: e.message }); continue; }
      if ((e as Error).name === "BudgetExceededError") throw e;   // budget stops discovery outright
      skipped.push({ provider: p.id, reason: `error: ${(e as Error).message}` });
    }
  }
  return { candidates: out, skipped };
}

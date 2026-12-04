import type { Sql } from "../publishing/sql-store";

/**
 * Learning from humans and results. Approval rates are Laplace-smoothed so one review does
 * not swing a provider or asset to 0% or 100%. Engagement is normalized per brand so a big
 * account does not drown out a small one. These numbers only re-rank eligible assets; they
 * can never make an ineligible (unlicensed, wrong player, low-res) asset selectable.
 */

export function smoothedRate(approved: number, total: number, prior = 0.5, weight = 2): number {
  return (approved + prior * weight) / (total + weight);
}

export interface ReviewTally { approved: number; rejected: number }

export function approvalRate(t: ReviewTally): number {
  return smoothedRate(t.approved, t.approved + t.rejected);
}

export function engagementScore(m: { impressions?: number; likes?: number; comments?: number; shares?: number; saves?: number }): number {
  const imp = Math.max(1, m.impressions ?? 0);
  return ((m.likes ?? 0) + 3 * (m.comments ?? 0) + 4 * (m.shares ?? 0) + 4 * (m.saves ?? 0)) / imp;
}

/** Approval rates per asset for one brand, from the human review history (asset_reviews). */
export async function loadAssetApprovalRates(sql: Sql, brandId: string): Promise<Map<string, number>> {
  const r = await sql.query<{ asset_id: string; approved: string; rejected: string }>(
    `select asset_id,
            count(*) filter (where decision = 'approve') as approved,
            count(*) filter (where decision = 'reject')  as rejected
       from asset_reviews where brand_id = $1 group by asset_id`, [brandId]);
  return new Map(r.rows.map((x) => [x.asset_id, approvalRate({ approved: Number(x.approved), rejected: Number(x.rejected) })]));
}

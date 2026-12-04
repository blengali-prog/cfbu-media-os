import { compareImages } from "./deduplication";
import type { AssetCandidate, Assessment, MediaRequest } from "./types";

/**
 * Picks one asset per slot for a post. Only auto-selectable assessments are eligible (cover
 * slots need premium). Ranking blends quality, story relevance, brand fit and freshness:
 * assets this brand used recently or often rank lower. Hard rules:
 *   * an asset (or a near-duplicate of it) appears once per carousel; the cover photo is never reused inside
 *   * the cover's player must be in the story the slides tell
 *   * historical slots only take images from the requested season (enforced in scoring)
 */

export interface Slot { index: number; request: MediaRequest }
export interface Pick { slot: number; candidateId: string | null; score?: number }
export interface Selection { picks: Pick[]; problems: string[] }

export interface PoolItem { candidate: AssetCandidate; assessment: Assessment }

const norm = (s: string) => s.normalize("NFKD").replace(/[^\w ]/g, "").toLowerCase().trim();

export function rankScore(item: PoolItem, brandId: string, now = new Date(), recencyDays = 14): number {
  const c = item.candidate;
  let s = item.assessment.score;
  const brandUses = c.brandUsage?.[brandId] ?? 0;
  s -= 4 * brandUses;                                           // spread usage across the library
  if (c.lastUsedAt) {
    const days = (now.getTime() - new Date(c.lastUsedAt).getTime()) / 86_400_000;
    if (days < recencyDays) s -= 15 * (1 - days / recencyDays); // recently used: strong penalty, fading out
  }
  if (c.approvalRate !== undefined) s += 6 * (c.approvalRate - 0.5);   // learned from human reviews
  return s;
}

function sameImage(a: AssetCandidate, b: AssetCandidate): boolean {
  if (a.id === b.id) return true;
  return !!(a.measured && b.measured && compareImages(a.measured, b.measured));
}

export function selectAssets(slots: Slot[], pools: Map<number, PoolItem[]>, brandId: string, now = new Date()): Selection {
  const problems: string[] = [];
  const chosen: AssetCandidate[] = [];
  const picks: Pick[] = [];
  // Cover first, then slides in order.
  const ordered = [...slots].sort((a, b) => (a.request.role === "cover" ? -1 : 0) - (b.request.role === "cover" ? -1 : 0) || a.index - b.index);
  for (const slot of ordered) {
    const pool = (pools.get(slot.index) ?? [])
      .filter((p) => p.assessment.autoSelectable && (slot.request.role !== "cover" || p.assessment.tier === "premium"))
      .filter((p) => !chosen.some((c) => sameImage(c, p.candidate)))
      .sort((a, b) => rankScore(b, brandId, now) - rankScore(a, brandId, now));
    const best = pool[0];
    if (!best) { picks.push({ slot: slot.index, candidateId: null }); problems.push(`slot ${slot.index}: no eligible asset (needs manual pick)`); continue; }
    chosen.push(best.candidate);
    picks.push({ slot: slot.index, candidateId: best.candidate.id, score: best.assessment.score });
  }

  // The cover's player must be part of the story slides.
  const coverSlot = slots.find((s) => s.request.role === "cover");
  const coverPick = coverSlot && picks.find((p) => p.slot === coverSlot.index)?.candidateId;
  if (coverSlot && coverPick) {
    const cover = chosen.find((c) => c.id === coverPick)!;
    const coverPlayers = cover.players.map((p) => norm(p.name));
    const storyPlayers = new Set(slots.filter((s) => s.request.role !== "cover").flatMap((s) => s.request.players.map((p) => norm(p.name))));
    if (coverPlayers.length && !coverPlayers.some((p) => storyPlayers.has(p))) {
      problems.push(`cover shows ${cover.players.map((p) => p.name).join(", ")}, who is not in the story slides`);
    }
  }
  picks.sort((a, b) => a.slot - b.slot);
  return { picks, problems };
}

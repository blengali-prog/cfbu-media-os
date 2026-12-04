import { assessLicense } from "./licensing";
import { MIN_SIDE_DEFAULT } from "./image";
import type { AssetCandidate, Assessment, Blocker, MediaRequest, ScoreBreakdown, Tier, VisualVerification } from "./types";

/**
 * Photo scoring (Engineering Upgrade 001):
 *   identity 25 · team/uniform 20 · sharpness+resolution 15 · story relevance 15
 *   composition 10 · lighting 10 · uniqueness 5
 *   90-100 premium cover · 80-89 slide · 70-79 manual review · <70 reject
 * Hard blockers stop automatic selection whatever the score.
 */

export const WEIGHTS = { playerIdentity: 25, teamUniform: 20, sharpnessResolution: 15, storyRelevance: 15, composition: 10, lighting: 10, uniqueness: 5 } as const;
export const IDENTITY_MIN_CONFIDENCE = 0.8;
export const UNIFORM_MIN_CONFIDENCE = 0.8;
export const EXACT_PLAY_MIN_CONFIDENCE = 0.9;

/** Blockers that make the candidate unusable (reject). Others send it to a human. */
const FATAL: ReadonlySet<Blocker> = new Set(["WRONG_PLAYER", "WRONG_UNIFORM", "LOW_RESOLUTION", "WATERMARK", "WRONG_PLAY", "WRONG_SEASON", "DUPLICATE", "DISCOVERY_ONLY_SOURCE"]);

export function tierFor(score: number): Tier {
  if (score >= 90) return "premium";
  if (score >= 80) return "approved";
  if (score >= 70) return "manual_review";
  return "rejected";
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0));
const triPoints = (t: { match: string; confidence: number }, max: number) =>
  t.match === "yes" ? max * clamp01(t.confidence) : t.match === "uncertain" ? max * 0.4 * clamp01(t.confidence) : 0;

export interface ScoringContext {
  request: MediaRequest;
  minSide?: number;
  duplicateOf?: string | null;
  now?: Date;
}

export function assessCandidate(c: AssetCandidate, v: VisualVerification | undefined, ctx: ScoringContext): Assessment {
  const { request } = ctx;
  const minSide = ctx.minSide ?? MIN_SIDE_DEFAULT;
  const blockers = new Set<Blocker>();
  const reasons: string[] = [];

  // Rights first: no evidence, no auto-selection.
  const lic = assessLicense(c, ctx.now);
  lic.blockers.forEach((b) => blockers.add(b));
  reasons.push(...lic.reasons);

  // Resolution from the ORIGINAL bytes only. Provider-reported sizes are never trusted.
  if (!c.measured) { blockers.add("NOT_MEASURED"); reasons.push("original file not measured yet"); }
  else if (Math.min(c.measured.width, c.measured.height) < minSide) {
    blockers.add("LOW_RESOLUTION"); reasons.push(`${c.measured.width}x${c.measured.height} is below ${minSide}x${minSide}`);
  }

  if (ctx.duplicateOf) { blockers.add("DUPLICATE"); reasons.push(`duplicate of ${ctx.duplicateOf}`); }

  // Historical accuracy: the image must be from the season the story is about.
  if (request.season) {
    if (c.season && c.season !== request.season) { blockers.add("WRONG_SEASON"); reasons.push(`photo is from ${c.season}, story is ${request.season}`); }
    else if (!c.season) reasons.push("season of the photo unknown: needs a human check for a historical story");
  }

  const wantsPlayer = request.players.length > 0;
  const needsExactPlay = !!(request.requireExactPlay || request.playId);
  if (needsExactPlay && c.playId && request.playId && c.playId !== request.playId) {
    blockers.add("WRONG_PLAY"); reasons.push(`play ${c.playId} is not play ${request.playId}`);
  }

  let breakdown: ScoreBreakdown;
  if (!v) {
    reasons.push("not visually verified");
    breakdown = { playerIdentity: 0, teamUniform: 0, sharpnessResolution: 0, storyRelevance: 0, composition: 0, lighting: 0, uniqueness: 0 };
    if (wantsPlayer) blockers.add("UNCERTAIN_PLAYER");
    blockers.add("UNCERTAIN_UNIFORM");
    if (needsExactPlay) blockers.add("EXACT_PLAY_UNCERTAIN");
  } else {
    if (wantsPlayer) {
      if (v.playerIdentity.match === "no") { blockers.add("WRONG_PLAYER"); reasons.push(`pictured: ${v.playerIdentity.who ?? "someone else"}`); }
      else if (v.playerIdentity.match === "uncertain" || v.playerIdentity.confidence < IDENTITY_MIN_CONFIDENCE) blockers.add("UNCERTAIN_PLAYER");
    }
    if (v.teamUniform.match === "no") { blockers.add("WRONG_UNIFORM"); reasons.push(`uniform reads as ${v.teamUniform.observedTeam ?? "another team"}`); }
    else if (v.teamUniform.match === "uncertain" || v.teamUniform.confidence < UNIFORM_MIN_CONFIDENCE) blockers.add("UNCERTAIN_UNIFORM");
    if (v.watermark.present && v.watermark.confidence >= 0.5) { blockers.add("WATERMARK"); reasons.push("visible watermark"); }
    if (needsExactPlay) {
      if (!v.exactPlay || v.exactPlay.match === "uncertain" || v.exactPlay.confidence < EXACT_PLAY_MIN_CONFIDENCE) blockers.add("EXACT_PLAY_UNCERTAIN");
      else if (v.exactPlay.match === "no") blockers.add("WRONG_PLAY");
    }

    const side = c.measured ? Math.min(c.measured.width, c.measured.height) : 0;
    const resFactor = clamp01(side / (minSide * 2));                       // full marks at 2x the minimum
    const usage = c.usageCount ?? 0;
    breakdown = {
      playerIdentity: wantsPlayer ? triPoints(v.playerIdentity, WEIGHTS.playerIdentity) : WEIGHTS.playerIdentity,
      teamUniform: triPoints(v.teamUniform, WEIGHTS.teamUniform),
      sharpnessResolution: WEIGHTS.sharpnessResolution * (0.6 * clamp01(v.sharpness) + 0.4 * resFactor),
      storyRelevance: WEIGHTS.storyRelevance * clamp01(v.storyRelevance),
      composition: WEIGHTS.composition * clamp01(v.composition),
      lighting: WEIGHTS.lighting * clamp01(v.lighting),
      uniqueness: ctx.duplicateOf ? 0 : WEIGHTS.uniqueness / (1 + 0.5 * usage),
    };
  }

  const score = Math.round(Object.values(breakdown).reduce((a, b) => a + b, 0) * 10) / 10;
  let tier = tierFor(score);
  const bl = [...blockers];
  if (bl.some((b) => FATAL.has(b))) tier = "rejected";
  else if (bl.length && (tier === "premium" || tier === "approved")) tier = "manual_review";

  const verified = !!v && !bl.length;
  const autoSelectable = verified && (request.role === "cover" ? tier === "premium" : tier === "premium" || tier === "approved")
    && !(request.season && !c.season);
  return { candidateId: c.id, score, breakdown, tier, blockers: bl, autoSelectable, reasons };
}

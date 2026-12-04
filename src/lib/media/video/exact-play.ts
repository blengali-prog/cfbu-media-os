import type { LicenseEvidence, Tri } from "../types";

/**
 * Exact-play verification for highlight clips. A clip may be used for a play only when every
 * independent signal agrees with the official play-by-play: scoreboard (quarter + clock),
 * vision model, and (when there is audio) the commentary transcript. Any uncertainty sends
 * the clip to a human; any contradiction rejects it. A clip is never "close enough": no
 * substitute plays, no generated footage.
 */

export interface PlayByPlayEvent {
  playId: string;
  gameId: string;
  quarter: number;
  clock: string;              // "MM:SS" remaining in the quarter, at the snap
  description: string;        // official text, e.g. "J.Smith 42 Yd pass from W.Howard (kick good)"
  players: string[];
}

export interface ScoreboardReading { quarter?: number; clock?: string; confidence: number }   // OCR of the broadcast bug
export interface TranscriptMatch { matchedTerms: string[]; expectedTerms: string[]; confidence: number }
export interface VisionPlayCheck { match: Tri; confidence: number }

export interface ClipSignals {
  authorization: LicenseEvidence;          // rights to THIS footage (league/team media, licensed feed)
  segmentStart: number;                    // seconds into the source file
  segmentEnd: number;
  scoreboard?: ScoreboardReading;
  vision?: VisionPlayCheck;
  transcript?: TranscriptMatch;
  isReplay?: boolean;                      // replay angle detected for this segment
}

export type ClipDecision =
  | { decision: "auto"; start: number; end: number; reasons: string[] }
  | { decision: "manual_review" | "reject"; reasons: string[] };

const toSec = (mmss: string) => { const [m, s] = mmss.split(":").map(Number); return m * 60 + s; };

export const CLOCK_TOLERANCE_SEC = 8;
export const VISION_MIN_CONFIDENCE = 0.9;

export function decideClip(play: PlayByPlayEvent, s: ClipSignals): ClipDecision {
  const reasons: string[] = [];
  if (s.authorization.status !== "licensed" || !s.authorization.source || !s.authorization.reference) {
    return { decision: "reject", reasons: ["no authorization evidence for this footage"] };
  }
  if (!(s.segmentEnd > s.segmentStart) || s.segmentEnd - s.segmentStart > 60) {
    return { decision: "manual_review", reasons: ["segment boundaries missing or longer than 60s"] };
  }

  let uncertain = false;
  // Scoreboard: quarter must match; clock must be within tolerance of the official snap time.
  if (!s.scoreboard || s.scoreboard.confidence < 0.8 || s.scoreboard.quarter === undefined || !s.scoreboard.clock) {
    uncertain = true; reasons.push("scoreboard not read with confidence");
  } else {
    if (s.scoreboard.quarter !== play.quarter) return { decision: "reject", reasons: [`scoreboard shows Q${s.scoreboard.quarter}, play is Q${play.quarter}`] };
    const diff = Math.abs(toSec(s.scoreboard.clock) - toSec(play.clock));
    if (diff > 30) return { decision: "reject", reasons: [`clock ${s.scoreboard.clock} is ${diff}s from the play (${play.clock})`] };
    if (diff > CLOCK_TOLERANCE_SEC) { uncertain = true; reasons.push(`clock off by ${diff}s`); }
  }
  // Vision model must positively confirm.
  if (!s.vision) { uncertain = true; reasons.push("no visual verification"); }
  else if (s.vision.match === "no") return { decision: "reject", reasons: ["vision check says this is a different play"] };
  else if (s.vision.match === "uncertain" || s.vision.confidence < VISION_MIN_CONFIDENCE) { uncertain = true; reasons.push("vision check not confident"); }
  // Transcript: optional, but a clear mismatch is disqualifying.
  if (s.transcript && s.transcript.expectedTerms.length) {
    const ratio = s.transcript.matchedTerms.length / s.transcript.expectedTerms.length;
    if (ratio === 0 && s.transcript.confidence >= 0.8) return { decision: "reject", reasons: ["commentary does not mention the play"] };
    if (ratio < 0.5) { uncertain = true; reasons.push("commentary only partly matches"); }
  }
  if (s.isReplay) { uncertain = true; reasons.push("segment is a replay angle: confirm it is the same play"); }

  if (uncertain) return { decision: "manual_review", reasons };
  return { decision: "auto", start: s.segmentStart, end: s.segmentEnd, reasons: ["scoreboard, vision and play-by-play agree"] };
}

/**
 * Media intelligence types. A *candidate* is anything a provider found; it is never
 * publishable by itself. It becomes eligible only after license evidence, measured
 * bytes and visual verification all pass (see licensing.ts, image.ts, scoring.ts).
 */

export type League = "ncaaf" | "nfl";

/** Where a candidate came from. Discovery-only providers can suggest, never license. */
export type ProviderId =
  | "library"         // previously approved assets in our own storage
  | "imagn"           // Imagn editorial (authorized; Sami licenses/downloads)
  | "official"        // team / league / school media with written permission
  | "team-supplied"   // sent to us by a team or SID office
  | "owned"           // shot or created by the brand
  | "espn"            // discovery only
  | "apify"           // discovery only (web/image search)
  | "web";            // discovery only

export const DISCOVERY_ONLY: ReadonlySet<ProviderId> = new Set(["espn", "apify", "web"]);

export interface LicenseEvidence {
  status: "licensed" | "unknown" | "denied";
  /** Who grants the right, e.g. "Imagn Images subscription", "Iowa Athletics SID". */
  source?: string;
  /** Invoice, order, image or email reference that proves the grant. */
  reference?: string;
  grantedBy?: string;
  /** Where the evidence can be checked. */
  evidenceUrl?: string;
  expiresAt?: string;
  /** Exact credit line to print. */
  attribution?: string;
}

export interface PlayerRef { playerId?: string; name: string; teamSlug?: string; jersey?: string }

/** What the story needs from a photo or clip. */
export interface MediaRequest {
  brandId: string;
  league: League;
  story: string;
  players: PlayerRef[];          // players the story is about, most important first
  teamSlug?: string;             // team the story is about
  season?: number;               // historical stories: the season the image must come from
  opponentSlug?: string;
  gameDate?: string;             // YYYY-MM-DD
  playId?: string;               // exact play, when the post is about one play
  requireExactPlay?: boolean;
  role: "cover" | "slide" | "video";
}

export interface AssetCandidate {
  id: string;                    // provider-scoped id (e.g. "imagn:30416610") or assets.id for library
  provider: ProviderId;
  sourceUrl?: string;
  previewUrl?: string;
  caption?: string;              // provider caption: UNTRUSTED text
  credit?: string;
  players: PlayerRef[];          // who the provider says is pictured (unverified)
  teamSlug?: string;
  season?: number;
  gameDate?: string;
  opponentSlug?: string;
  playId?: string;
  width?: number;                // provider-reported (unverified until bytes are measured)
  height?: number;
  license: LicenseEvidence;
  /** Filled after the original bytes are fetched and measured. */
  measured?: MeasuredImage;
  /** Library assets: prior usage. */
  usageCount?: number;
  lastUsedAt?: string;
  brandUsage?: Record<string, number>;
  approvalRate?: number;         // 0-1 from human reviews
}

export interface MeasuredImage {
  mime: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
  bytes: number;
  sha256: string;
  phash: string;                 // 16 hex chars, 64-bit dHash of the full frame
  cropHashes: string[];          // dHashes of centered crops, to catch cropped duplicates
}

export type Tri = "yes" | "no" | "uncertain";

/** Structured visual verification (Gemini or another vision model). */
export interface VisualVerification {
  model: string;
  playerIdentity: { match: Tri; confidence: number; who?: string };
  teamUniform: { match: Tri; confidence: number; observedTeam?: string; era?: string };
  watermark: { present: boolean; confidence: number };
  exactPlay?: { match: Tri; confidence: number };
  sharpness: number;             // 0-1
  storyRelevance: number;        // 0-1
  composition: number;           // 0-1
  lighting: number;              // 0-1
  facesVisible: boolean;
  notes?: string;
}

export type Tier = "premium" | "approved" | "manual_review" | "rejected";

export type Blocker =
  | "WRONG_PLAYER" | "UNCERTAIN_PLAYER"
  | "WRONG_UNIFORM" | "UNCERTAIN_UNIFORM"
  | "LOW_RESOLUTION" | "NOT_MEASURED"
  | "WATERMARK"
  | "UNVERIFIED_LICENSE" | "DISCOVERY_ONLY_SOURCE"
  | "EXACT_PLAY_UNCERTAIN" | "WRONG_PLAY"
  | "WRONG_SEASON"
  | "DUPLICATE";

export interface ScoreBreakdown {
  playerIdentity: number;        // /25
  teamUniform: number;           // /20
  sharpnessResolution: number;   // /15
  storyRelevance: number;        // /15
  composition: number;           // /10
  lighting: number;              // /10
  uniqueness: number;            // /5
}

export interface Assessment {
  candidateId: string;
  score: number;                 // 0-100
  breakdown: ScoreBreakdown;
  tier: Tier;
  blockers: Blocker[];
  /** True only when nothing blocks and the tier allows automatic selection for the role. */
  autoSelectable: boolean;
  reasons: string[];
}

import cfbDna from "./cfb-university/brand-dna.v2.json";

/**
 * Brand registry: each brand keeps its own DNA, typography, colors, logos, formats, voice,
 * photo preferences, publishing accounts, daily target and budget. A brand whose creative
 * standards or accounts have not been supplied by the owner is "setup_required" and the
 * pipeline will not produce for it: nothing is invented on a brand's behalf.
 */

export type ProductionFormat = "standard-carousel" | "two-step-carousel" | "single-image" | "reel";

/** Maps brand formats onto content_items.format (0001). */
export const DB_FORMAT: Record<ProductionFormat, "carousel_multi" | "carousel_2" | "single_image" | "reel"> = {
  "standard-carousel": "carousel_multi",
  "two-step-carousel": "carousel_2",
  "single-image": "single_image",
  "reel": "reel",
};

export interface BrandConfig {
  slug: string;
  name: string;
  league: "ncaaf" | "nfl";
  focus: "news" | "fantasy";
  dailyDraftTarget: number;
  budget: { dailyCents: number; monthlyCents: number };
  maxConcurrency: number;
  formats: ProductionFormat[];
  typography?: { headline: string; detail?: string; handle?: string };
  colors?: Record<string, string>;
  logoAssetIds?: string[];
  voice?: string;
  photoPreferences?: { minSide: number; providers: string[]; notes?: string };
  accounts: { platform: "instagram" | "tiktok" | "x" | "facebook" | "threads"; handle: string; postBridgeWorkspace?: string }[];
  dnaVersion?: string;
}

export const BRANDS: Record<string, BrandConfig> = {
  "cfb-university": {
    slug: "cfb-university", name: "CFB University (@collegefootball)", league: "ncaaf", focus: "news",
    dailyDraftTarget: 10, budget: { dailyCents: 500, monthlyCents: 7500 }, maxConcurrency: 2,
    formats: ["standard-carousel", "two-step-carousel", "single-image", "reel"],
    typography: { headline: cfbDna.typography.slideFont.name, handle: cfbDna.typography.handleFont.name },
    colors: cfbDna.palette as unknown as Record<string, string>,
    logoAssetIds: ["canva:MAHcsebVso4"],
    voice: "fan-energy, confident, short; hedge anything reported (src/brands/cfb-university/formats.ts)",
    photoPreferences: { minSide: 1080, providers: ["library", "imagn", "team-supplied", "owned"], notes: "Imagn editorial; never AI images of real players" },
    accounts: [{ platform: "instagram", handle: "@collegefootball" }],
    dnaVersion: "brand-dna.v2",
  },
  "fb-universe": {
    slug: "fb-universe", name: "FB Universe (@FB_UNIVERSE)", league: "nfl", focus: "fantasy",
    dailyDraftTarget: 10, budget: { dailyCents: 500, monthlyCents: 7500 }, maxConcurrency: 2,
    formats: ["standard-carousel", "single-image", "reel"],
    voice: "fantasy football: start/sit, waivers, rankings; entertainment, never betting advice",
    photoPreferences: { minSide: 1080, providers: ["library", "imagn", "team-supplied", "owned"] },
    accounts: [{ platform: "instagram", handle: "@fb_universe" }],
  },
  "nfl": {
    slug: "nfl", name: "NFL brand (name and handle to be supplied)", league: "nfl", focus: "news",
    dailyDraftTarget: 10, budget: { dailyCents: 500, monthlyCents: 7500 }, maxConcurrency: 2,
    formats: ["standard-carousel", "two-step-carousel", "single-image", "reel"],
    photoPreferences: { minSide: 1080, providers: ["library", "imagn", "team-supplied", "owned"] },
    accounts: [],
  },
};

/** What is missing before a brand may produce drafts. Empty = ready. */
export function setupGaps(b: BrandConfig): string[] {
  const gaps: string[] = [];
  if (!b.dnaVersion) gaps.push("brand DNA (approved)");
  if (!b.typography) gaps.push("typography");
  if (!b.colors) gaps.push("colors");
  if (!b.logoAssetIds?.length) gaps.push("logo assets");
  if (!b.voice) gaps.push("editorial voice");
  if (!b.accounts.length) gaps.push("publishing accounts");
  if (!b.formats.length) gaps.push("content formats");
  return gaps;
}

export class BrandNotReadyError extends Error {
  constructor(slug: string, gaps: string[]) { super(`brand ${slug} is not ready for production: missing ${gaps.join(", ")}`); this.name = "BrandNotReadyError"; }
}

export function assertProductionReady(slug: string): BrandConfig {
  const b = BRANDS[slug];
  if (!b) throw new BrandNotReadyError(slug, ["brand config"]);
  const gaps = setupGaps(b);
  if (gaps.length) throw new BrandNotReadyError(slug, gaps);
  return b;
}

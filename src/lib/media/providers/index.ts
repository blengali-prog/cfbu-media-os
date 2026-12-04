import type { Sql } from "../../publishing/sql-store";
import { DISCOVERY_ONLY, type AssetCandidate, type MediaRequest, type ProviderId } from "../types";

/**
 * Asset providers, in priority order: our approved library, Imagn (authorized), official /
 * team-supplied media, then discovery-only sources. Every provider returns CANDIDATES.
 * Discovery-only providers never attach license evidence.
 */

export interface MediaProvider {
  readonly id: ProviderId;
  readonly discoveryOnly: boolean;
  /** Estimated cost per search, for the budget guard (0 for free sources). */
  readonly costMicros: number;
  search(req: MediaRequest, limit: number): Promise<AssetCandidate[]>;
}

export class NotConfiguredError extends Error {
  constructor(provider: string, what: string) { super(`${provider} is not configured: ${what}`); this.name = "NotConfiguredError"; }
}

/* ---------- 1. Library: assets we already hold, licensed and not rejected ---------- */

export class LibraryProvider implements MediaProvider {
  readonly id = "library" as const;
  readonly discoveryOnly = false;
  readonly costMicros = 0;
  constructor(private readonly sql: Sql) {}

  async search(req: MediaRequest, limit: number): Promise<AssetCandidate[]> {
    const names = req.players.map((p) => p.name.toLowerCase());
    const r = await this.sql.query<any>(
      `select a.id, a.source_url, a.attribution, a.license, a.width, a.height, a.season, a.game_date, a.play_id,
              a.usage_count, a.last_used_at, t.slug as team_slug, o.slug as opponent_slug,
              coalesce(json_agg(json_build_object('name', p.full_name, 'playerId', p.id)) filter (where p.id is not null), '[]') as players,
              (select json_object_agg(u.brand_id, u.n) from (select brand_id, count(*) n from asset_usage where asset_id = a.id group by brand_id) u) as brand_usage
         from assets a
         left join teams t on t.id = a.team_id
         left join teams o on o.id = a.opponent_team_id
         left join asset_players ap on ap.asset_id = a.id
         left join players p on p.id = ap.player_id
        where a.brand_id = $1 and a.kind = 'photo'
          and a.license->>'status' = 'licensed'
          and a.verification_status not in ('rejected','human_rejected')
          and ($2::text is null or t.slug = $2)
          and ($3::int is null or a.season = $3)
        group by a.id, t.slug, o.slug
       having cardinality($4::text[]) = 0
           or bool_or(lower(p.full_name) = any($4::text[]))
        order by a.usage_count asc, a.created_at desc
        limit $5`,
      [req.brandId, req.teamSlug ?? null, req.season ?? null, names, limit]);
    return r.rows.map((x) => ({
      id: x.id, provider: "library", sourceUrl: x.source_url ?? undefined, credit: x.attribution ?? undefined,
      players: typeof x.players === "string" ? JSON.parse(x.players) : x.players,
      teamSlug: x.team_slug ?? undefined, opponentSlug: x.opponent_slug ?? undefined,
      season: x.season ?? undefined, gameDate: x.game_date ?? undefined, playId: x.play_id ?? undefined,
      width: x.width ?? undefined, height: x.height ?? undefined,
      license: { status: x.license?.status ?? "unknown", source: x.license?.source, reference: x.license?.reference,
                 expiresAt: x.license?.expires_at, attribution: x.license?.attribution ?? x.attribution },
      usageCount: x.usage_count, lastUsedAt: x.last_used_at ?? undefined, brandUsage: x.brand_usage ?? {},
    }));
  }
}

/* ---------- 2. Imagn: found in the browser (Sami is signed in), licensed when Sami downloads ---------- */

export interface ImagnHit { imageId: string; setId?: string; caption?: string; photographer: string; date?: string; players?: string[]; teamSlug?: string; season?: number }

/** Imagn has no API access here: hits come from the built-in-browser search (docs/DAILY_BATCH.md step 3). */
export function candidatesFromImagn(hits: ImagnHit[], licensed: ReadonlySet<string> = new Set()): AssetCandidate[] {
  return hits.map((h) => ({
    id: `imagn:${h.imageId}`, provider: "imagn",
    previewUrl: `https://cdn.imagn.com/image/thumb/450-425/${h.imageId}.jpg`,   // preview only: never used as the published file
    sourceUrl: h.setId ? `https://imagn.com/setImages/${h.setId}` : undefined,
    caption: h.caption, credit: h.photographer,
    players: (h.players ?? []).map((name) => ({ name, teamSlug: h.teamSlug })),
    teamSlug: h.teamSlug, season: h.season, gameDate: h.date,
    license: licensed.has(h.imageId)
      ? { status: "licensed", source: "Imagn Images", reference: `imagn:${h.imageId}`, attribution: h.photographer }
      : { status: "unknown", source: "Imagn Images", reference: `imagn:${h.imageId}`, attribution: h.photographer },
  }));
}

/* ---------- 3. Discovery-only: Apify image search, ESPN ---------- */

export interface ApifyOptions { token: string; actorId: string; fetchImpl?: typeof fetch; costMicros?: number }

/** Runs a configured Apify actor synchronously and maps image results. Results are leads only. */
export class ApifyImageSearch implements MediaProvider {
  readonly id = "apify" as const;
  readonly discoveryOnly = true;
  readonly costMicros: number;
  constructor(private readonly o: ApifyOptions) { this.costMicros = o.costMicros ?? 5_000; }

  async search(req: MediaRequest, limit: number): Promise<AssetCandidate[]> {
    if (!this.o.token || !this.o.actorId) throw new NotConfiguredError("apify", "APIFY_TOKEN and APIFY_IMAGE_ACTOR_ID");
    const q = [req.players.map((p) => p.name).join(" "), req.teamSlug, req.season].filter(Boolean).join(" ");
    const f = this.o.fetchImpl ?? fetch;
    const res = await f(`https://api.apify.com/v2/acts/${encodeURIComponent(this.o.actorId)}/run-sync-get-dataset-items?timeout=60`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${this.o.token}` },
      body: JSON.stringify({ query: q, maxResults: limit }),
    });
    if (!res.ok) throw new Error(`apify HTTP ${res.status}`);
    const items = (await res.json()) as any[];
    return (Array.isArray(items) ? items : []).slice(0, limit).map((it, i) => ({
      id: `apify:${it.id ?? i}:${String(it.imageUrl ?? it.url ?? "").slice(-24)}`,
      provider: "apify",
      sourceUrl: typeof it.url === "string" ? it.url : undefined,
      previewUrl: typeof it.imageUrl === "string" ? it.imageUrl : undefined,
      caption: typeof it.title === "string" ? it.title : undefined,   // untrusted
      players: [], width: Number(it.width) || undefined, height: Number(it.height) || undefined,
      license: { status: "unknown" },                                 // never licensed by a search
    }));
  }
}

/** ESPN: no existing implementation was found in this repository; wire the existing service here. */
export class EspnPhotoDiscovery implements MediaProvider {
  readonly id = "espn" as const;
  readonly discoveryOnly = true;
  readonly costMicros = 0;
  constructor(private readonly impl?: (req: MediaRequest, limit: number) => Promise<AssetCandidate[]>) {}
  async search(req: MediaRequest, limit: number): Promise<AssetCandidate[]> {
    if (!this.impl) throw new NotConfiguredError("espn", "no ESPN discovery service connected (not found in cfbu-media-os)");
    const found = await this.impl(req, limit);
    return found.map((c) => ({ ...c, provider: "espn", license: { status: "unknown" } }));  // strip any claimed license
  }
}

export const isDiscoveryOnly = (p: ProviderId) => DISCOVERY_ONLY.has(p);

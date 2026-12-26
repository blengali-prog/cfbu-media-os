import {
  AmbiguousOutcomeError,
  ProviderRejectedError,
  type CreatePostInput,
  type MediaFile,
  type ProviderAccount,
  type ProviderPost,
  type ProviderPostResult,
  type ProviderPostStatus,
  type PublishingProvider,
} from "./types";

/**
 * Live Post Bridge client. Endpoints and fields per the official OpenAPI spec:
 *   GET  /v1/social-accounts
 *   POST /v1/media/create-upload-url  { name, mime_type, size_bytes } -> { media_id, upload_url }
 *   PUT  <upload_url>
 *   POST /v1/posts   { caption, social_accounts, media, scheduled_at, platform_configurations }
 *   GET  /v1/posts, GET/DELETE /v1/posts/{id}
 *   GET  /v1/post-results?post_id=
 * Limits: 10 requests/second per key; no webhooks; no idempotency header.
 *
 * The API key is read from the server environment only. It is never logged.
 */

if (typeof window !== "undefined") throw new Error("postbridge.ts must only run on the server");

const BASE = "https://api.post-bridge.com";
const MIN_INTERVAL_MS = 110; // stay under 10 req/s

export class PostBridgeClient implements PublishingProvider {
  readonly name = "post-bridge";
  readonly isMock = false;
  private lastCall = 0;

  constructor(
    private readonly apiKey: string = requireEnv("POST_BRIDGE_API_KEY"),
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 20_000,
  ) {}

  async listAccounts(): Promise<ProviderAccount[]> {
    const out: ProviderAccount[] = [];
    for (let offset = 0; ; offset += 100) {
      const page = items(await this.request<unknown>("GET", `/v1/social-accounts?limit=100&offset=${offset}`));
      for (const a of page) {
        out.push({ id: a.id, platform: a.platform, username: a.username, needsReconnect: !!a.needs_reconnect });
      }
      if (page.length < 100) break;
    }
    return out;
  }

  async uploadMedia(file: MediaFile): Promise<{ mediaId: string }> {
    const r = await this.request<{ media_id: string; upload_url: string }>("POST", "/v1/media/create-upload-url", {
      name: file.name,
      mime_type: file.mimeType,
      size_bytes: file.bytes.byteLength,
    });
    const put = await this.withTimeout((signal) =>
      this.fetchImpl(r.upload_url, {
        method: "PUT",
        headers: { "Content-Type": file.mimeType },
        body: file.bytes as unknown as BodyInit,
        signal,
      }),
    );
    if (!put.ok) throw new ProviderRejectedError(`media upload failed (${put.status})`, put.status);
    return { mediaId: r.media_id };
  }

  /** NOT retried automatically: a timeout here is ambiguous and must be reconciled by the caller. */
  async createPost(input: CreatePostInput): Promise<ProviderPost> {
    const body: Record<string, unknown> = {
      caption: input.caption,
      social_accounts: input.accountIds,
      media: input.mediaIds,
    };
    if (input.scheduledAt) body.scheduled_at = input.scheduledAt;
    if (input.platformConfigurations && Object.keys(input.platformConfigurations).length) {
      body.platform_configurations = input.platformConfigurations;
    }
    const r = await this.request<any>("POST", "/v1/posts", body, { retry: false });
    return toPost(r);
  }

  async getPost(id: string): Promise<ProviderPost> {
    return toPost(await this.request<any>("GET", `/v1/posts/${encodeURIComponent(id)}`));
  }

  async listPosts(params: { limit?: number; offset?: number } = {}): Promise<ProviderPost[]> {
    const q = new URLSearchParams({ limit: String(params.limit ?? 50), offset: String(params.offset ?? 0) });
    return items(await this.request<unknown>("GET", `/v1/posts?${q}`)).map(toPost);
  }

  async deletePost(id: string): Promise<void> {
    await this.request("DELETE", `/v1/posts/${encodeURIComponent(id)}`);
  }

  async listPostResults(postId: string): Promise<ProviderPostResult[]> {
    const r = items(await this.request<unknown>("GET", `/v1/post-results?post_id=${encodeURIComponent(postId)}`));
    return r.map((x) => ({
      id: String(x.id),
      postId: String(x.post_id),
      accountId: Number(x.social_account_id),
      success: !!x.success,
      error: x.error ? (typeof x.error === "string" ? x.error : JSON.stringify(x.error)) : null,
      url: x.platform_data?.url ?? null,
    }));
  }

  // ---------------------------------------------------------------

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    opts: { retry?: boolean } = {},
  ): Promise<T> {
    const retry = opts.retry ?? method === "GET";
    for (let attempt = 0; ; attempt++) {
      await this.throttle();
      let res: Response;
      try {
        res = await this.withTimeout((signal) =>
          this.fetchImpl(BASE + path, {
            method,
            headers: {
              Authorization: `Bearer ${this.apiKey}`,
              ...(body ? { "Content-Type": "application/json" } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
            signal,
          }),
        );
      } catch (err) {
        if (retry && attempt < 3) { await sleep(backoff(attempt)); continue; }
        // For non-idempotent calls we cannot know whether the server acted.
        throw new AmbiguousOutcomeError(`${method} ${path} did not complete`, scrub(err));
      }
      if (res.status === 429 || res.status >= 500) {
        if (retry && attempt < 3) { await sleep(retryAfter(res) ?? backoff(attempt)); continue; }
        if (res.status >= 500 && method === "POST") {
          throw new AmbiguousOutcomeError(`${method} ${path} returned ${res.status}`);
        }
      }
      const text = await res.text();
      const json = text ? safeJson(text) : undefined;
      if (!res.ok) throw new ProviderRejectedError(`${method} ${path} -> ${res.status}`, res.status, json);
      return json as T;
    }
  }

  /** Reserves the next slot before waiting, so calls made at the same time still space out. */
  private async throttle() {
    const now = Date.now();
    const slot = Math.max(now, this.lastCall + MIN_INTERVAL_MS);
    this.lastCall = slot;
    if (slot > now) await sleep(slot - now);
  }

  private async withTimeout<R>(fn: (signal: AbortSignal) => Promise<R>): Promise<R> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), this.timeoutMs);
    try { return await fn(ctl.signal); } finally { clearTimeout(t); }
  }
}

/** List endpoints may return an array or a { data: [...] } page; accept both. */
function items(r: unknown): any[] {
  if (Array.isArray(r)) return r;
  const d = (r as { data?: unknown })?.data;
  return Array.isArray(d) ? d : [];
}

function toPost(p: any): ProviderPost {
  const status = String(p.status ?? (p.is_draft ? "draft" : "unknown")) as ProviderPostStatus;
  return {
    id: String(p.id),
    caption: p.caption ?? "",
    status: ["scheduled", "processing", "posted", "failed", "draft"].includes(status) ? status : "unknown",
    scheduledAt: p.scheduled_at ?? null,
    accountIds: (p.social_accounts ?? []).map((a: any) => Number(typeof a === "object" ? a.id : a)),
    createdAt: p.created_at ?? new Date(0).toISOString(),
  };
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set on the server`);
  return v;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const backoff = (attempt: number) => 500 * 2 ** attempt + Math.floor(Math.random() * 250);
const retryAfter = (res: Response) => {
  const v = Number(res.headers.get("retry-after"));
  return Number.isFinite(v) && v > 0 ? v * 1000 : null;
};
const safeJson = (t: string) => { try { return JSON.parse(t); } catch { return t; } };
/** Never let an Authorization header leak into logs via error objects. */
const scrub = (e: unknown) => (e instanceof Error ? new Error(e.message.replace(/Bearer\s+\S+/g, "Bearer [redacted]")) : e);

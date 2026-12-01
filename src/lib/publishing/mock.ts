import {
  AmbiguousOutcomeError,
  ProviderRejectedError,
  type CreatePostInput,
  type MediaFile,
  type ProviderAccount,
  type ProviderPost,
  type ProviderPostResult,
  type PublishingProvider,
} from "./types";

export type Fault = "timeout-after-create" | "timeout-before-create" | "reject";

/**
 * MOCK Post Bridge. Clearly labeled (isMock = true) so it is never mistaken for the live
 * integration. Supports fault injection to prove duplicate-safety.
 */
export class MockPostBridge implements PublishingProvider {
  readonly name = "post-bridge (MOCK)";
  readonly isMock = true;
  readonly posts: ProviderPost[] = [];
  readonly media = new Map<string, MediaFile>();
  private seq = 0;
  private faults: Fault[] = [];
  /** Simulate a provider that strips zero-width characters from captions. */
  stripZeroWidth = false;

  constructor(private readonly accounts: ProviderAccount[] = [
    { id: 101, platform: "instagram", username: "cfbuniversity", needsReconnect: false },
  ]) {}

  injectFault(f: Fault) { this.faults.push(f); }

  async listAccounts() { return this.accounts; }

  async uploadMedia(file: MediaFile) {
    const mediaId = `mock_media_${++this.seq}`;
    this.media.set(mediaId, file);
    return { mediaId };
  }

  async createPost(input: CreatePostInput): Promise<ProviderPost> {
    const fault = this.faults.shift();
    if (fault === "timeout-before-create") throw new AmbiguousOutcomeError("mock timeout before create");
    if (fault === "reject") throw new ProviderRejectedError("mock rejected", 400);
    for (const id of input.mediaIds) if (!this.media.has(id)) throw new ProviderRejectedError("unknown media", 400);
    const post: ProviderPost = {
      id: `mock_post_${++this.seq}`,
      caption: this.stripZeroWidth ? input.caption.replace(/[​-‍⁠]/g, "") : input.caption,
      status: input.scheduledAt ? "scheduled" : "processing",
      scheduledAt: input.scheduledAt ?? null,
      accountIds: [...input.accountIds],
      createdAt: new Date().toISOString(),
    };
    this.posts.unshift(post);
    if (fault === "timeout-after-create") throw new AmbiguousOutcomeError("mock timeout after create");
    return post;
  }

  async getPost(id: string) {
    const p = this.posts.find((x) => x.id === id);
    if (!p) throw new ProviderRejectedError("not found", 404);
    return p;
  }

  async listPosts({ limit = 50, offset = 0 } = {}) { return this.posts.slice(offset, offset + limit); }

  async deletePost(id: string) {
    const i = this.posts.findIndex((x) => x.id === id);
    if (i < 0) throw new ProviderRejectedError("not found", 404);
    if (this.posts[i].status === "posted") throw new ProviderRejectedError("published posts cannot be deleted", 400);
    this.posts.splice(i, 1);
  }

  async listPostResults(postId: string): Promise<ProviderPostResult[]> {
    const p = await this.getPost(postId);
    if (p.status !== "posted") return [];
    return p.accountIds.map((a, i) => ({ id: `${postId}_${i}`, postId, accountId: a, success: true, error: null, url: null }));
  }

  /** Test helper: pretend the scheduled time arrived. */
  markPosted(id: string) {
    const p = this.posts.find((x) => x.id === id);
    if (p) p.status = "posted";
  }
}

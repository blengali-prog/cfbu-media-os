/**
 * Provider-agnostic publishing interface. Post Bridge is the first implementation;
 * the rest of the system only talks to this interface.
 *
 * Shapes follow Post Bridge's published OpenAPI spec (https://www.post-bridge.com/openapi.json),
 * checked 2026-12-01.
 */

export type ProviderPostStatus = "scheduled" | "processing" | "posted" | "failed" | "draft" | "unknown";

export interface ProviderAccount {
  id: number;
  platform: string;
  username: string;
  needsReconnect: boolean;
}

export interface CreatePostInput {
  caption: string;
  accountIds: number[];
  mediaIds: string[];
  /** ISO-8601 UTC. Omit to publish immediately. */
  scheduledAt?: string | null;
  platformConfigurations?: Record<string, unknown>;
}

export interface ProviderPost {
  id: string;
  caption: string;
  status: ProviderPostStatus;
  scheduledAt: string | null;
  accountIds: number[];
  createdAt: string;
}

export interface ProviderPostResult {
  id: string;
  postId: string;
  accountId: number;
  success: boolean;
  error: string | null;
  url: string | null;
}

export interface MediaFile {
  name: string;
  mimeType: "image/png" | "image/jpeg" | "video/mp4" | "video/quicktime" | "application/pdf";
  bytes: Uint8Array;
}

export interface PublishingProvider {
  readonly name: string;
  /** True for test doubles. The UI must label mock results as mock. */
  readonly isMock: boolean;
  listAccounts(): Promise<ProviderAccount[]>;
  uploadMedia(file: MediaFile): Promise<{ mediaId: string }>;
  createPost(input: CreatePostInput): Promise<ProviderPost>;
  getPost(id: string): Promise<ProviderPost>;
  listPosts(params?: { limit?: number; offset?: number }): Promise<ProviderPost[]>;
  deletePost(id: string): Promise<void>;
  listPostResults(postId: string): Promise<ProviderPostResult[]>;
}

/** Raised when we cannot tell whether the provider acted (timeout, dropped connection). */
export class AmbiguousOutcomeError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "AmbiguousOutcomeError";
  }
}

/** Raised when the provider definitely refused the request. Safe to retry after fixing. */
export class ProviderRejectedError extends Error {
  constructor(message: string, readonly status: number, readonly body?: unknown) {
    super(message);
    this.name = "ProviderRejectedError";
  }
}

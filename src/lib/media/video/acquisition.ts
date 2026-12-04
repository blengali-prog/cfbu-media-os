import { safeFetchBytes, type SafeFetchOptions } from "../safe-fetch";
import type { LicenseEvidence } from "../types";

/**
 * Authorized video acquisition. Footage is fetched only when it carries authorization
 * evidence and comes from an allow-listed host (league/team media portals or a licensed
 * feed configured by the owner). Social and broadcast re-uploads are never fetched.
 * yt-dlp, where installed on the video worker, is only for allow-listed hosts too.
 */

export class UnauthorizedFootageError extends Error {}

export interface FootageSource { url: string; authorization: LicenseEvidence }

export function assertAuthorized(src: FootageSource, allowedHosts: string[]) {
  const a = src.authorization;
  if (a.status !== "licensed" || !a.source || !a.reference) throw new UnauthorizedFootageError("no authorization evidence for this footage");
  const host = new URL(src.url).hostname;
  if (!allowedHosts.some((h) => host === h || host.endsWith(`.${h}`))) throw new UnauthorizedFootageError(`host ${host} is not an authorized footage source`);
}

export async function fetchAuthorizedFile(src: FootageSource, allowedHosts: string[], opts: Omit<SafeFetchOptions, "allowedHosts">) {
  assertAuthorized(src, allowedHosts);
  return safeFetchBytes(src.url, { ...opts, allowedHosts, acceptMime: /^video\/(mp4|quicktime)$/ });
}

/** yt-dlp arguments for an authorized, allow-listed page (run on the video worker, not in Vercel). */
export function ytDlpArgs(src: FootageSource, allowedHosts: string[], outPath: string, maxMb = 500): string[] {
  assertAuthorized(src, allowedHosts);
  return ["--no-playlist", "--no-part", "--max-filesize", `${maxMb}M`, "-f", "bv*[height<=1080]+ba/b[height<=1080]", "-o", outPath, src.url];
}

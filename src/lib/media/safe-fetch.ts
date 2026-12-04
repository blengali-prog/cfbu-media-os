import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Fetching bytes from URLs that came from outside (provider results, captions, search).
 * Every URL is untrusted: https only, no credentials, no private/loopback/metadata
 * addresses (checked after DNS resolution and again on every redirect), a hard byte cap
 * enforced while streaming, and a timeout.
 */

export class UnsafeUrlError extends Error {
  constructor(message: string) { super(message); this.name = "UnsafeUrlError"; }
}
export class DownloadTooLargeError extends Error {
  constructor(readonly limit: number) { super(`download exceeds ${limit} bytes`); this.name = "DownloadTooLargeError"; }
}

export interface SafeFetchOptions {
  maxBytes: number;
  timeoutMs?: number;
  maxRedirects?: number;
  /** If set, only these hosts (or their subdomains) are allowed. */
  allowedHosts?: string[];
  fetchImpl?: typeof fetch;
  resolve?: (host: string) => Promise<string[]>;
  acceptMime?: RegExp;
}

const BLOCKED_HOSTNAMES = /(^|\.)(localhost|local|internal|intranet|home|lan|corp|localdomain)$/i;

function v4ToInt(ip: string): number {
  return ip.split(".").reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
}
function inV4(ip: string, cidr: string): boolean {
  const [base, bits] = cidr.split("/");
  const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  return (v4ToInt(ip) & mask) === (v4ToInt(base) & mask);
}
const PRIVATE_V4 = ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
  "192.0.0.0/24", "192.0.2.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3"];

/** True for any address a server-side fetch must never reach. */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return PRIVATE_V4.some((c) => inV4(ip, c));
  if (kind === 6) {
    const a = ip.toLowerCase();
    if (a === "::" || a === "::1") return true;
    const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(a) || a.startsWith("64:ff9b:") || a.startsWith("2001:db8");
  }
  return true; // not an IP at all: refuse rather than guess
}

/** Static checks on the URL string itself. */
export function checkUrl(raw: string, allowedHosts?: string[]): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new UnsafeUrlError(`not a URL: ${raw.slice(0, 80)}`); }
  if (u.protocol !== "https:") throw new UnsafeUrlError(`only https is allowed (${u.protocol})`);
  if (u.username || u.password) throw new UnsafeUrlError("credentials in URL are not allowed");
  if (u.port && u.port !== "443") throw new UnsafeUrlError(`non-standard port ${u.port}`);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (BLOCKED_HOSTNAMES.test(host)) throw new UnsafeUrlError(`internal hostname ${host}`);
  if (isIP(host) && isPrivateAddress(host)) throw new UnsafeUrlError(`private address ${host}`);
  if (isIP(host)) throw new UnsafeUrlError("raw IP addresses are not allowed");
  if (allowedHosts && !allowedHosts.some((h) => host === h || host.endsWith(`.${h}`))) {
    throw new UnsafeUrlError(`host ${host} is not on the allow list`);
  }
  return u;
}

async function defaultResolve(host: string): Promise<string[]> {
  return (await lookup(host, { all: true, verbatim: true })).map((r) => r.address);
}

/** Resolve and refuse hosts that point at private space (DNS rebinding / SSRF). */
export async function assertPublicHost(host: string, resolve = defaultResolve) {
  const addrs = await resolve(host);
  if (!addrs.length) throw new UnsafeUrlError(`${host} did not resolve`);
  const bad = addrs.find(isPrivateAddress);
  if (bad) throw new UnsafeUrlError(`${host} resolves to private address ${bad}`);
}

export interface FetchedBytes { url: string; bytes: Uint8Array; contentType: string }

export async function safeFetchBytes(raw: string, opts: SafeFetchOptions): Promise<FetchedBytes> {
  const f = opts.fetchImpl ?? fetch;
  const resolve = opts.resolve ?? defaultResolve;
  const maxRedirects = opts.maxRedirects ?? 3;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 20_000);
  try {
    let url = raw;
    for (let hop = 0; ; hop++) {
      const u = checkUrl(url, opts.allowedHosts);
      await assertPublicHost(u.hostname, resolve);
      const res = await f(u.toString(), { redirect: "manual", signal: ctl.signal });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc || hop >= maxRedirects) throw new UnsafeUrlError("too many or empty redirects");
        url = new URL(loc, u).toString();
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${u.hostname}`);
      const contentType = res.headers.get("content-type") ?? "";
      if (opts.acceptMime && !opts.acceptMime.test(contentType)) {
        throw new UnsafeUrlError(`unexpected content type ${contentType || "(none)"}`);
      }
      const declared = Number(res.headers.get("content-length") ?? "0");
      if (declared > opts.maxBytes) throw new DownloadTooLargeError(opts.maxBytes);
      const bytes = await readCapped(res, opts.maxBytes, ctl);
      return { url: u.toString(), bytes, contentType };
    }
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(res: Response, max: number, ctl: AbortController): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { ctl.abort(); await reader.cancel().catch(() => {}); throw new DownloadTooLargeError(max); }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
}

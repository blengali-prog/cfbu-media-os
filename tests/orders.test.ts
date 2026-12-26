import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mapLimit } from "../src/lib/parallel";
import { PostBridgeClient } from "../src/lib/publishing/postbridge";

/**
 * Order-of-events checks on the real code: every order in which overlapping work can finish or
 * fail, not just the ones we thought of. Each rule must also catch a bug planted on purpose.
 */

type MapLimit = typeof mapLimit;
const flush = async () => { for (let i = 0; i < 8; i++) await null; };

/** Runs one schedule. Each choice settles one task in flight; returns the broken rule, or how many choices come next. */
async function play(fn: MapLimit, n: number, limit: number, choices: number[]): Promise<string | number> {
  const live: Array<{ i: number; ok: (v: string) => void; no: (e: Error) => void }> = [];
  let peak = 0, firstError = -1, startedAfterError = false, result: unknown = "pending";
  fn(Array.from({ length: n }, (_, i) => i), limit, (i) => new Promise<string>((ok, no) => {
    if (firstError >= 0) startedAfterError = true;
    live.push({ i, ok, no }); peak = Math.max(peak, live.length);
  })).then((v) => { result = v; }, (e) => { result = e; });
  await flush();
  for (const c of choices) {
    const [t] = live.splice(c >> 1, 1);
    if (c & 1) { if (firstError < 0) firstError = t.i; t.no(new Error(String(t.i))); } else t.ok(`r${t.i}`);
    await flush();
    if (live.length && result !== "pending") return "returns only when nothing is running";
    if (startedAfterError) return "starts nothing after a failure";
    if (peak > limit) return "respects the limit";
  }
  if (live.length) return live.length * 2;
  if (result === "pending") return "always finishes";
  if (firstError >= 0) return result instanceof Error && result.message === String(firstError) ? 0 : "reports the first failure";
  return JSON.stringify(result) === JSON.stringify(Array.from({ length: n }, (_, i) => `r${i}`)) ? 0 : "keeps slide order";
}

async function explore(fn: MapLimit) {
  let orders = 0;
  const broken = new Set<string>();
  for (const [n, limit] of [[0, 4], [1, 4], [3, 2], [4, 4], [5, 2], [5, 3]]) {
    const queue: number[][] = [[]];
    while (queue.length) {
      const choices = queue.pop()!;
      const r = await play(fn, n, limit, choices);
      if (typeof r === "string") broken.add(r);
      else if (r === 0) orders++;
      else for (let c = 0; c < r; c++) queue.push([...choices, c]);
    }
  }
  return { orders, broken: [...broken] };
}

const source = ts.transpileModule(readFileSync(new URL("../src/lib/parallel.ts", import.meta.url), "utf8"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText.replace(/export /g, "");
const planted = (from: string, to: string): MapLimit => {
  if (!source.includes(from)) throw new Error(`planted bug no longer applies: ${from}`);
  return new Function(`${source.replace(from, to)}; return mapLimit;`)();
};

describe("overlapping uploads and renders, every finishing order", () => {
  it("breaks no rule", async () => {
    const r = await explore(mapLimit);
    expect(r.broken).toEqual([]);
    expect(r.orders).toBeGreaterThan(1000);
    console.log(`${r.orders} complete orders checked`);
  });
  it.each([
    ["keeps slide order", "out[i] = await fn(items[i], i)", "{ const v = await fn(items[i], i); out[done++] = v; }", "let next = 0", "let done = 0, next = 0"],
    ["starts nothing after a failure", "!failed && next", "next"],
    ["respects the limit", "Math.min(limit, items.length)", "items.length"],
    ["reports the first failure", "throw error;", ";"],
    ["returns only when nothing is running", "await Promise.all(", "await Promise.race("],
    ["always finishes", "failed = true;", "failed = true; await new Promise(() => {});"],
  ])("catches a planted bug: %s", async (rule, from, to, from2?: string, to2?: string) => {
    if (from2) {
      if (!source.includes(from) || !source.includes(from2)) throw new Error("planted bug no longer applies");
      const fn = new Function(`${source.replace(from, to).replace(from2, to2!)}; return mapLimit;`)();
      expect((await explore(fn)).broken).toContain(rule);
    } else expect((await explore(planted(from, to))).broken).toContain(rule);
  });
});

describe("Post Bridge limit of 10 calls a second", () => {
  afterEach(() => vi.useRealTimers());

  /** Most calls that ever fall inside one second, for calls arriving at the given times. */
  async function busiest(arrivals: number[], sabotage?: (c: any) => void) {
    vi.useFakeTimers({ now: 1_000_000 });
    const at: number[] = [];
    const client = new PostBridgeClient("k", (async () => { at.push(Date.now()); return new Response("{}"); }) as typeof fetch);
    sabotage?.(client);
    const calls = arrivals.map(async (ms) => { await new Promise((r) => setTimeout(r, ms)); await client.getPost("1"); });
    await vi.runAllTimersAsync();
    await Promise.all(calls);
    vi.useRealTimers();
    expect(at).toHaveLength(arrivals.length);
    return Math.max(...at.map((t) => at.filter((u) => u >= t && u < t + 1000).length));
  }

  it("holds for bursts and 200 random arrival patterns", async () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    expect(await busiest(Array(24).fill(0))).toBeLessThanOrEqual(10);
    for (let k = 0; k < 200; k++) expect(await busiest(Array.from({ length: 14 }, () => rnd(400)))).toBeLessThanOrEqual(10);
  });
  it("catches the old pacing, which let calls that arrive together through together", async () => {
    const old = (c: any) => { c.throttle = async () => { const w = c.lastCall + 110 - Date.now(); if (w > 0) await new Promise((r) => setTimeout(r, w)); c.lastCall = Date.now(); }; };
    // The first call goes out alone; the rest all wait for the same moment.
    expect(await busiest(Array(24).fill(0), old)).toBeGreaterThan(10);
  });
});

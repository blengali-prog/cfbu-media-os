import { describe, expect, it } from "vitest";
import { mapLimit } from "../src/lib/parallel";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("mapLimit", () => {
  it("keeps order and never exceeds the limit", async () => {
    let live = 0, peak = 0;
    const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n) => { peak = Math.max(peak, ++live); await wait(n * 3); live--; return n * 10; });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(peak).toBe(2);
    expect(await mapLimit([], 4, async () => 1)).toEqual([]);
  });
  it("stops starting work after a failure and reports the first error", async () => {
    const started: number[] = [];
    await expect(mapLimit([0, 1, 2, 3, 4], 2, async (n) => { started.push(n); await wait(n === 0 ? 5 : 20); if (n < 2) throw new Error(`e${n}`); })).rejects.toThrow("e0");
    expect(started).toEqual([0, 1]);
  });
});

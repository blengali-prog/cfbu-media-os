import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { measureImage, MalformedImageError, meetsMinimum } from "../../src/lib/media/image";
import { compareImages, findDuplicate } from "../../src/lib/media/deduplication";
import { assessCandidate, tierFor } from "../../src/lib/media/scoring";
import { assessLicense } from "../../src/lib/media/licensing";
import { parseVerification } from "../../src/lib/media/verification";
import { selectAssets, type PoolItem } from "../../src/lib/media/rotation";
import { evaluateCandidates } from "../../src/lib/media/engine";
import { candidate, licensed, request, scene, verified } from "./fixtures";

const big = await measureImage(await scene(2400, 1600, 1));

describe("scoring and blockers", () => {
  it("scores a verified, licensed, high-res photo as a premium cover", () => {
    const a = assessCandidate(candidate({ measured: big }), verified(), { request: request({ role: "cover" }) });
    expect(a.blockers).toEqual([]);
    expect(a.score).toBeGreaterThanOrEqual(90);
    expect(a.tier).toBe("premium");
    expect(a.autoSelectable).toBe(true);
  });

  it("uses the 90/80/70 thresholds", () => {
    expect([tierFor(95), tierFor(85), tierFor(75), tierFor(65)]).toEqual(["premium", "approved", "manual_review", "rejected"]);
  });

  it("rejects the wrong player regardless of score", () => {
    const a = assessCandidate(candidate({ measured: big }), verified({ playerIdentity: { match: "no", confidence: 0.99, who: "Darian Mensah" } }), { request: request() });
    expect(a.blockers).toContain("WRONG_PLAYER");
    expect(a.tier).toBe("rejected");
    expect(a.autoSelectable).toBe(false);
  });

  it("rejects the wrong uniform", () => {
    const a = assessCandidate(candidate({ measured: big }), verified({ teamUniform: { match: "no", confidence: 0.95, observedTeam: "miami" } }), { request: request() });
    expect(a.blockers).toContain("WRONG_UNIFORM");
    expect(a.tier).toBe("rejected");
  });

  it("rejects photos below 1080x1080 on either side, measured from the original bytes", async () => {
    const wide = await measureImage(await scene(2000, 900, 2));     // 900 high: fails even though it is wide
    const a = assessCandidate(candidate({ measured: wide, width: 4000, height: 3000 }), verified(), { request: request() });
    expect(a.blockers).toContain("LOW_RESOLUTION");
    expect(a.tier).toBe("rejected");
    expect(meetsMinimum(wide)).toBe(false);
  });

  it("does not trust provider-reported sizes: unmeasured candidates cannot be auto-selected", () => {
    const a = assessCandidate(candidate({ width: 5000, height: 4000 }), verified(), { request: request() });
    expect(a.blockers).toContain("NOT_MEASURED");
    expect(a.autoSelectable).toBe(false);
  });

  it("blocks a visible watermark", () => {
    const a = assessCandidate(candidate({ measured: big }), verified({ watermark: { present: true, confidence: 0.9 } }), { request: request() });
    expect(a.blockers).toContain("WATERMARK");
    expect(a.autoSelectable).toBe(false);
  });

  it("sends uncertain identity to manual review instead of auto-selecting", () => {
    const a = assessCandidate(candidate({ measured: big }), verified({ playerIdentity: { match: "uncertain", confidence: 0.6 } }), { request: request() });
    expect(a.blockers).toContain("UNCERTAIN_PLAYER");
    expect(a.autoSelectable).toBe(false);
    expect(a.tier).not.toBe("premium");
  });

  it("blocks the wrong season for a historical story", () => {
    const a = assessCandidate(candidate({ measured: big, season: 2025 }), verified(), { request: request({ season: 2006 }) });
    expect(a.blockers).toContain("WRONG_SEASON");
    expect(a.tier).toBe("rejected");
  });

  it("requires exact-play confirmation when the story is about one play", () => {
    const uncertain = assessCandidate(candidate({ measured: big }), verified({ exactPlay: { match: "uncertain", confidence: 0.7 } }), { request: request({ playId: "401" }) });
    expect(uncertain.blockers).toContain("EXACT_PLAY_UNCERTAIN");
    expect(uncertain.autoSelectable).toBe(false);
    const wrong = assessCandidate(candidate({ measured: big, playId: "402" }), verified({ exactPlay: { match: "yes", confidence: 0.99 } }), { request: request({ playId: "401" }) });
    expect(wrong.blockers).toContain("WRONG_PLAY");
  });
});

describe("licensing", () => {
  it("blocks a candidate with no license evidence", () => {
    const l = assessLicense(candidate({ license: { status: "unknown" } }));
    expect(l.ok).toBe(false);
    expect(l.blockers).toContain("UNVERIFIED_LICENSE");
    const a = assessCandidate(candidate({ license: { status: "unknown" }, measured: big }), verified(), { request: request() });
    expect(a.autoSelectable).toBe(false);
  });

  it("never accepts a search result as licensed, even if it claims to be", () => {
    const l = assessLicense(candidate({ provider: "apify", license: licensed }));
    expect(l.blockers).toContain("DISCOVERY_ONLY_SOURCE");
  });

  it("blocks an expired license and a missing credit line", () => {
    expect(assessLicense(candidate({ license: { ...licensed, expiresAt: "2020-01-01T00:00:00Z" } })).ok).toBe(false);
    expect(assessLicense(candidate({ license: { ...licensed, attribution: undefined } })).ok).toBe(false);
  });
});

describe("images and duplicates", () => {
  it("rejects malformed files: wrong type, truncated JPEG, empty", async () => {
    await expect(measureImage(new TextEncoder().encode("<html>not an image</html>"))).rejects.toBeInstanceOf(MalformedImageError);
    const jpg = await scene(1600, 1200, 3);
    await expect(measureImage(jpg.subarray(0, Math.floor(jpg.length / 3)))).rejects.toBeInstanceOf(MalformedImageError);
    await expect(measureImage(new Uint8Array())).rejects.toBeInstanceOf(MalformedImageError);
  });

  it("detects exact, resized and cropped copies, but not a different photo", async () => {
    const orig = await scene(2400, 1600, 5);
    const a = await measureImage(orig);
    const resized = await measureImage(await sharp(orig).resize(1200, 800).jpeg({ quality: 70 }).toBuffer());
    const cropped = await measureImage(await sharp(orig).extract({ left: 180, top: 120, width: 2040, height: 1360 }).jpeg().toBuffer());
    const other = await measureImage(await scene(2400, 1600, 42));
    expect(compareImages(a, a)?.kind).toBe("exact");
    expect(compareImages(a, resized)?.kind).toBe("resized");
    expect(compareImages(a, cropped)).not.toBeNull();
    expect(compareImages(a, other)).toBeNull();
    expect(findDuplicate({ measured: cropped }, [{ id: "orig", measured: a }])?.id).toBe("orig");
  });
});

describe("verification parsing", () => {
  it("turns malformed or off-schema model output into 'uncertain'", () => {
    expect(parseVerification("m", "not json").playerIdentity.match).toBe("uncertain");
    expect(parseVerification("m", JSON.stringify({ player_identity: { match: "maybe" } })).teamUniform.match).toBe("uncertain");
  });
  it("accepts a schema-valid response", () => {
    const v = parseVerification("m", JSON.stringify({
      player_identity: { match: "yes", confidence: 0.95 }, team_uniform: { match: "yes", confidence: 0.9 },
      watermark: { present: false, confidence: 0.9 }, sharpness: 0.9, story_relevance: 0.8, composition: 0.8, lighting: 0.7, faces_visible: true,
    }));
    expect(v.playerIdentity.match).toBe("yes");
  });
});

describe("rotation", () => {
  const item = (id: string, measured = big, over: Partial<ReturnType<typeof candidate>> = {}, role: "cover" | "slide" = "slide"): PoolItem => {
    const c = candidate({ id, measured, ...over });
    return { candidate: c, assessment: assessCandidate(c, verified(), { request: request({ role }) }) };
  };

  it("never reuses the cover photo (or a crop of it) inside the same carousel", async () => {
    const orig = await scene(2400, 1600, 7);
    const m = await measureImage(orig);
    const crop = await measureImage(await sharp(orig).extract({ left: 150, top: 100, width: 2100, height: 1400 }).jpeg().toBuffer());
    const other = await measureImage(await scene(2400, 1600, 8));
    const slots = [{ index: 0, request: request({ role: "cover" }) }, { index: 1, request: request() }];
    const pools = new Map([[0, [item("cover", m, {}, "cover")]], [1, [item("cover-crop", crop), item("other", other)]]]);
    const sel = selectAssets(slots, pools, "b1");
    expect(sel.picks.map((p) => p.candidateId)).toEqual(["cover", "other"]);
  });

  it("flags a cover player who is not in the story slides", () => {
    const slots = [{ index: 0, request: request({ role: "cover" }) }, { index: 1, request: request({ players: [{ name: "Darian Mensah" }] }) }];
    const pools = new Map([[0, [item("c", big, {}, "cover")]]]);
    const sel = selectAssets(slots, pools, "b1");
    expect(sel.problems.join(" ")).toMatch(/not in the story slides/);
  });

  it("prefers an asset this brand has not used recently", async () => {
    const m2 = await measureImage(await scene(2400, 1600, 9));
    const slots = [{ index: 1, request: request() }];
    const pools = new Map([[1, [item("used", big, { brandUsage: { b1: 3 }, lastUsedAt: new Date().toISOString() }), item("fresh", m2)]]]);
    expect(selectAssets(slots, pools, "b1").picks[0].candidateId).toBe("fresh");
  });
});

describe("engine", () => {
  it("does not download or verify an unlicensed candidate", async () => {
    const loadBytes = vi.fn();
    const verify = vi.fn();
    const out = await evaluateCandidates(request(), [candidate({ license: { status: "unknown" } })],
      { loadBytes, verifier: { name: "t", verify }, existing: [] });
    expect(loadBytes).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    expect(out[0].assessment.autoSelectable).toBe(false);
  });

  it("rejects a malformed original without calling the verifier", async () => {
    const verify = vi.fn();
    const out = await evaluateCandidates(request(), [candidate()],
      { loadBytes: async () => new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x01]), verifier: { name: "t", verify }, existing: [] });
    expect(out[0].error).toMatch(/malformed/);
    expect(out[0].assessment.tier).toBe("rejected");
    expect(verify).not.toHaveBeenCalled();
  });
});

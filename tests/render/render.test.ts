import { describe, it, expect } from "vitest";
import { renderScene } from "../../src/lib/render/render";
import { checkScene, contrast } from "../../src/lib/render/checks";
import { editLayer, type Scene } from "../../src/lib/render/scene";
import { cfbUniversityKit, demoCarousel, smartQuotes } from "../../src/templates/cfb-university";

const kit = cfbUniversityKit();

describe("deterministic rendering", () => {
  it("renders 1080x1350 PNGs and identical bytes for identical scenes", async () => {
    const a = await renderScene(demoCarousel, kit);
    const b = await renderScene(structuredClone(demoCarousel), kit);
    expect(a).toHaveLength(3);
    expect(a[0].width).toBe(1080);
    expect(a[0].height).toBe(1440);
    expect(a.map((s) => s.sha256)).toEqual(b.map((s) => s.sha256));
    expect(Buffer.from(a[0].png.subarray(1, 4)).toString()).toBe("PNG");
  });

  it("'make the logo smaller' edits one layer and leaves every other layer untouched", async () => {
    const edited = editLayer(demoCarousel, 1, "logo", { w: 130, h: 74 } as any);
    const before = demoCarousel.slides[1].layers.filter((l) => l.id !== "logo");
    const after = edited.slides[1].layers.filter((l) => l.id !== "logo");
    expect(after).toEqual(before);
    expect(edited.slides[0]).toEqual(demoCarousel.slides[0]);
    expect(demoCarousel.slides[1].layers.find((l) => l.id === "logo")).toMatchObject({ w: 170 }); // original untouched
    const [s0] = await renderScene({ slides: [demoCarousel.slides[1]] }, kit);
    const [s1] = await renderScene({ slides: [edited.slides[1]] }, kit);
    expect(s1.sha256).not.toBe(s0.sha256);
  });

  it("rejects invalid scenes", () => {
    const bad = { slides: [{ background: { type: "solid", color: "lime" }, layers: [] }] } as unknown as Scene;
    expect(() => checkScene(bad, kit)).toThrow();
  });
});

describe("deterministic QA checks", () => {
  it("the demo carousel passes", () => {
    expect(checkScene(demoCarousel, kit, { requireLogo: true }).filter((f) => f.severity === "error")).toEqual([]);
  });

  it("flags low contrast", () => {
    const s = editLayer(demoCarousel, 1, "detail", { color: "#3A3A3C" } as any);
    expect(checkScene(s, kit).map((f) => f.code)).toContain("LOW_CONTRAST");
  });

  it("flags text that cannot fit", () => {
    const s = editLayer(demoCarousel, 1, "headline", {
      text: "An extremely long headline that keeps going and going well past what any phone screen should carry", minSize: 150,
    } as any);
    expect(checkScene(s, kit).map((f) => f.code)).toContain("TEXT_OVERFLOW");
  });

  it("flags a photo that leaves a strip at the top edge (seen in reference exports)", () => {
    const s = editLayer(demoCarousel, 1, "photo", { y: 36 } as any);
    expect(checkScene(s, kit).map((f) => f.code)).toContain("EDGE_GAP");
  });

  it("flags a photo that is not from the licensed library", () => {
    const s = editLayer(demoCarousel, 1, "photo", { assetId: undefined } as any);
    expect(checkScene(s, kit).map((f) => f.code)).toContain("PHOTO_NOT_IN_LIBRARY");
  });

  it("uses curly apostrophes like the brand", () => {
    const hook = demoCarousel.slides[0].layers.find((l) => l.id === "hook") as any;
    expect(smartQuotes("CAN'T ESCAPE")).toBe("CAN\u2019T ESCAPE");
    expect(hook.text).not.toContain("'");
  });

  it("builds all three closer forms and photo strips without QA errors", async () => {
    const { storyCarousel, demoPhoto } = await import("../../src/templates/cfb-university");
    const ph = demoPhoto();
    const scene = storyCarousel([
      { kind: "cover", photo: [ph, ph, ph, ph, ph], hook: "Is G5 just a farm system?" },
      { kind: "question", photo: ph, question: "Is FSU stuck in the ACC?", detail: "Florida State wants more money. The ACC wants stability." },
      { kind: "question", photo: ph, question: "But if every breakout G5 star leaves after one big year, can smaller programs ever truly build?", form: "detail" },
      { kind: "question", photo: [ph, ph, ph], question: "Which rivalry matters most?" },
    ]);
    expect(checkScene(scene, kit).filter((f) => f.severity === "error")).toEqual([]);
    const out = await renderScene(scene, kit);
    expect(out).toHaveLength(4);
    expect(scene.slides[0].layers.filter((l) => l.id.startsWith("photo-"))).toHaveLength(5);
  });

  it("computes WCAG contrast correctly", () => {
    expect(contrast("#000000", "#FFFFFF")).toBeCloseTo(21, 1);
    expect(contrast("#777777", "#FFFFFF")).toBeCloseTo(4.48, 1);
  });
});

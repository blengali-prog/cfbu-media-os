import { describe, it, expect } from "vitest";
import { renderScene } from "../../src/lib/render/render";
import { checkScene, contrast } from "../../src/lib/render/checks";
import { editLayer, type Scene } from "../../src/lib/render/scene";
import { cfbUniversityKit, demoCarousel } from "../../src/templates/cfb-university";

const kit = cfbUniversityKit();

describe("deterministic rendering", () => {
  it("renders 1080x1350 PNGs and identical bytes for identical scenes", async () => {
    const a = await renderScene(demoCarousel, kit);
    const b = await renderScene(structuredClone(demoCarousel), kit);
    expect(a).toHaveLength(2);
    expect(a[0].width).toBe(1080);
    expect(a[0].height).toBe(1350);
    expect(a.map((s) => s.sha256)).toEqual(b.map((s) => s.sha256));
    expect(Buffer.from(a[0].png.subarray(1, 4)).toString()).toBe("PNG");
  });

  it("'make the logo smaller' edits one layer and leaves every other layer untouched", async () => {
    const edited = editLayer(demoCarousel, 0, "logo-college", { size: 28 } as any);
    const before = demoCarousel.slides[0].layers.filter((l) => l.id !== "logo-college");
    const after = edited.slides[0].layers.filter((l) => l.id !== "logo-college");
    expect(after).toEqual(before);
    expect(edited.slides[1]).toEqual(demoCarousel.slides[1]);
    expect(demoCarousel.slides[0].layers.find((l) => l.id === "logo-college")).toMatchObject({ size: 40 }); // original untouched
    const [s0] = await renderScene({ slides: [demoCarousel.slides[0]] }, kit);
    const [s1] = await renderScene({ slides: [edited.slides[0]] }, kit);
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
    const s = editLayer(demoCarousel, 1, "card-1-t", { color: "#1C2330" } as any);
    expect(checkScene(s, kit).map((f) => f.code)).toContain("LOW_CONTRAST");
  });

  it("flags text that cannot fit", () => {
    const s = editLayer(demoCarousel, 0, "headline", {
      text: "An extremely long headline that keeps going and going well past what any phone screen should carry", minSize: 120,
    } as any);
    expect(checkScene(s, kit).map((f) => f.code)).toContain("TEXT_OVERFLOW");
  });

  it("computes WCAG contrast correctly", () => {
    expect(contrast("#000000", "#FFFFFF")).toBeCloseTo(21, 1);
    expect(contrast("#777777", "#FFFFFF")).toBeCloseTo(4.48, 1);
  });
});

import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { blocking, buildFromSpec, imageSize, validateCaption } from "../../src/pipeline/build";
import { readFileSync } from "node:fs";

const dir = join(__dirname, "fixtures");
const photo = { file: "photo-2400.jpg", provider: "imagn", imageId: "12345678", credit: "Test Photographer-Imagn Images" };
const caption = "Should Notre Dame get a playoff guarantee?\n\nStarting in 2026, a top-12 finish puts the Irish in, no conference title needed.\n\nSmart business or an unfair edge?";
const TOP25 = ["georgia", "texas", "miami", "indiana", "notre-dame", "ohio-state", "lsu", "ole-miss", "texas-am", "alabama",
  "usc", "texas-tech", "byu", "tennessee", "penn-state", "smu", "utah", "oregon", "missouri", "michigan", "oklahoma", "houston", "louisville", "virginia", "iowa"];

const carousel = {
  id: "nd-guarantee", story: "Notre Dame's CFP access deal", sources: [{ name: "ESPN" }], photos: { a: photo }, caption,
  post: { format: "story-carousel", slides: [
    { role: "cover", hook: "NOTRE DAME GUARANTEE", photo: "a" },
    { role: "story", headline: "TOP 12 AND IN", detail: "STARTING IN 2026, NOTRE DAME IS [[GUARANTEED A PLAYOFF BERTH]] IF IT FINISHES IN THE COMMITTEE'S FINAL TOP 12", photo: "a" },
    { role: "story", headline: "NO TITLE NEEDED", detail: "THE IRISH STAY INDEPENDENT AND STILL KEEP PROTECTED ACCESS EVEN IF THE PLAYOFF FORMAT CHANGES AGAIN", photo: "a" },
    { role: "closer", form: "headline", headline: "SHOULD NOTRE DAME HAVE THIS GUARANTEE?", photo: "a" },
  ] },
};

describe("post pipeline", () => {
  it("reads image sizes from headers", () => {
    expect(imageSize(readFileSync(join(dir, "photo-2400.jpg")))).toEqual({ w: 2400, h: 1600 });
  });
  it("builds each format from a spec", () => {
    const specs = [
      carousel,
      { ...carousel, id: "bama-drop", post: { format: "tweet-card", cards: [{ text: "The CFP Committee drops Alabama from #6 to #13.", photo: "a" }] } },
      { ...carousel, id: "top25-w14", photos: {}, post: { format: "rankings-top25", teams: TOP25, label: "WEEK 14" } },
      { ...carousel, id: "heisman-w14", post: { format: "rankings-watch", kicker: "2026 CFB RANKINGS", featured: { photo: "a", caption: "#1 PLAYER 1 · QB" },
        rows: TOP25.slice(0, 10).map((team, i) => ({ name: `Player ${i + 1}`, team, pos: "QB" })) } },
    ];
    for (const s of specs) {
      const b = buildFromSpec(s, dir);
      expect(blocking(b), s.id).toEqual([]);
    }
  });
  it("refuses photos without license details", () => {
    expect(() => buildFromSpec({ ...carousel, photos: { a: { file: "photo-2400.jpg" } } }, dir)).toThrow();
  });
  it("renders a preview while a photo is pending, but it cannot be approved", () => {
    const { file, ...pendingRef } = photo;
    const b = buildFromSpec({ ...carousel, photos: { a: { ...pendingRef, link: "https://imagn.com/" } } }, dir);
    expect(blocking(b).map((x) => x.code)).toEqual(["PHOTO_PENDING"]);
  });
  it("blocks low-resolution photos", () => {
    const b = buildFromSpec({ ...carousel, photos: { a: { ...photo, file: "photo-small.jpg" } } }, dir);
    expect(blocking(b).map((x) => x.code)).toContain("LOW_RES_IMAGE");
  });
  it("accepts 1080x1080 and blocks a short side under 1080", () => {
    expect(blocking(buildFromSpec({ ...carousel, photos: { a: { ...photo, file: "photo-1080.jpg" } } }, dir))).toEqual([]);
    const b = buildFromSpec({ ...carousel, photos: { a: { ...photo, file: "photo-wide-short.jpg" } } }, dir);
    expect(blocking(b).map((x) => x.code)).toContain("LOW_RES_IMAGE");
  });
  it("blocks copy that breaks the brand format", () => {
    const bad = structuredClone(carousel); (bad.post.slides[3] as any).headline = "NOTRE DAME HAS THIS GUARANTEE";
    expect(() => buildFromSpec(bad, dir)).toThrow(/question/);
  });
  it("checks the caption pattern", () => {
    expect(validateCaption(caption)).toEqual([]);
    expect(validateCaption("Big news.\n\nAlabama drops.").map((x) => x.code)).toEqual(expect.arrayContaining(["CAPTION_SHAPE", "CAPTION_NO_QUESTION"]));
    expect(validateCaption("Wow.\n\nThe coach was arrested last night.\n\nThoughts?").map((x) => x.code)).toContain("UNHEDGED_ALLEGATION");
  });
});

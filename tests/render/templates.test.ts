import { describe, expect, it } from "vitest";
import { renderScene } from "../../src/lib/render/render";
import { checkScene } from "../../src/lib/render/checks";
import { fitText, parseMarkup } from "../../src/lib/render/fit";
import { cfbUniversityKit, demoPhoto, storySlide } from "../../src/templates/cfb-university";
import { tweetCardKit, tweetCardSlide } from "../../src/templates/cfb-tweet-card";
import { rankingsKit, top25Grid, watchList } from "../../src/templates/cfb-rankings";
import { buildRankings, buildTweetCard, validateTweetCard } from "../../src/brands/cfb-university/formats";

const TOP25 = ["georgia", "texas", "miami", "indiana", "notre-dame", "ohio-state", "lsu", "ole-miss", "texas-am", "alabama",
  "usc", "texas-tech", "byu", "tennessee", "penn-state", "smu", "utah", "oregon", "missouri", "michigan", "oklahoma", "houston", "louisville", "virginia", "iowa"];
const errors = (f: { severity: string; code: string }[]) => f.filter((x) => x.severity === "error" && x.code !== "PHOTO_NOT_IN_LIBRARY");

describe("lime keyword highlight", () => {
  it("parses [[phrases]] and never draws the brackets", () => {
    const w = parseMarkup("NOTRE DAME GOT [[PROTECTED PLAYOFF ACCESS]] TODAY");
    expect(w.map((x) => x.text).join(" ")).toBe("NOTRE DAME GOT PROTECTED PLAYOFF ACCESS TODAY");
    expect(w.filter((x) => x.hl).map((x) => x.text)).toEqual(["PROTECTED", "PLAYOFF", "ACCESS"]);
  });
  it("keeps highlight runs through line wrapping and renders", async () => {
    const kit = cfbUniversityKit();
    const slide = storySlide(demoPhoto(), { detail: "MOSLEY HAS EXPLODED FOR 255 YARDS AND FOUR TOUCHDOWNS, ALREADY [[LEADING USC]] IN BOTH CATEGORIES" });
    const fit = fitText(slide.layers.find((l) => l.id === "detail") as any, kit);
    expect(fit.runs.flat().filter((r) => r.hl).map((r) => r.text).join(" ")).toBe("LEADING USC");
    const [png] = await renderScene({ slides: [slide] }, kit);
    expect(png.png.length).toBeGreaterThan(1000);
  });
});

describe("tweet card", () => {
  const media = { ...demoPhoto(), assetId: "a1" };
  it("puts the media band under the text in both forms", () => {
    for (const form of ["plain", "branded"] as const) {
      const s = tweetCardSlide({ form, text: "The CFP Committee drops Alabama from #6 to #13.", media });
      const text = s.layers.find((l) => l.id === "text")!, m = s.layers.find((l) => l.id === "media")!;
      expect(m.y).toBeGreaterThan(text.y + text.h);
      expect(m.x).toBe(0); expect(m.w).toBe(1080);
      expect(errors(checkScene({ slides: [s] }, tweetCardKit()))).toEqual([]);
    }
  });
  it("draws only the brand's own header", () => {
    const s = tweetCardSlide({ form: "branded", text: "Bryce Underwood has been BENCHED vs Penn State", media });
    expect(JSON.stringify(s)).toContain("@CollegeFootball");
  });
  it("validates copy: sentence case, sources, emoji note", () => {
    const issues = validateTweetCard({ sources: [], cards: [{ text: "Brock Bowers decided to come back from the NFL as well😮‍💨", media }] });
    expect(issues.map((i) => i.code)).toEqual(expect.arrayContaining(["NO_SOURCES", "EMOJI_DROPPED"]));
    expect(() => buildTweetCard({ sources: ["ESPN"], cards: [{ text: "Bryce Underwood has been BENCHED vs Penn State", media }] })).not.toThrow();
  });
});

describe("rankings", () => {
  it("renders a clean Top 25 grid and rejects a short list", async () => {
    const s = top25Grid({ label: "WEEK 3", teams: TOP25 });
    expect(errors(checkScene({ slides: [s] }, rankingsKit()))).toEqual([]);
    expect(() => buildRankings({ top25: { label: "WEEK 3", teams: TOP25.slice(1) } })).toThrow(/25 teams/);
    expect(() => buildRankings({ top25: { label: "WEEK 3", teams: [...TOP25.slice(0, 24), "georgia"] } })).toThrow(/twice/);
    const [r] = await renderScene({ slides: [s] }, rankingsKit());
    expect(r.width).toBe(1080); expect(r.height).toBe(1440);
  });
  it("renders a watch list with 10 rows", () => {
    const rows = TOP25.slice(0, 10).map((team, i) => ({ name: `Player ${i + 1}`, team, pos: "QB" }));
    const s = watchList({ kicker: "2026 CFB RANKINGS", rows, featured: { photo: { ...demoPhoto(), assetId: "a2" }, caption: "#1 PLAYER 1 · QB" } });
    expect(errors(checkScene({ slides: [s] }, rankingsKit()))).toEqual([]);
    expect(s.layers.filter((l) => l.id.endsWith("-chip"))).toHaveLength(10);
  });
});

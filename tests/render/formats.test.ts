import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { buildPost, validatePost, FORMATS, type PostDraft } from "../../src/brands/cfb-university/formats";
import { demoPhoto } from "../../src/templates/cfb-university";
import { checkScene } from "../../src/lib/render/checks";
import { cfbUniversityKit } from "../../src/templates/cfb-university";

const corpus = JSON.parse(readFileSync(new URL("../../src/brands/cfb-university/reference-copy.json", import.meta.url), "utf8"));
const ph = demoPhoto();

function toDraft(set: any): PostDraft {
  return {
    format: set.format,
    sources: [set.source ?? "published reference"],
    slides: set.slides.map((s: any) => ({ ...s, photo: s.layout === "strips" ? [ph, ph, ph, ph, ph] : ph })),
  };
}

describe("brand formats", () => {
  it("every complete published post passes its own format (the limits fit the brand)", () => {
    for (const set of corpus.sets.filter((s: any) => !s.partial)) {
      const errors = validatePost(toDraft(set)).filter((i) => i.severity === "error");
      expect({ set: set.id, errors }).toEqual({ set: set.id, errors: [] });
    }
  });

  it("every published post rebuilds into a renderable scene with no QA errors", () => {
    const kit = cfbUniversityKit();
    for (const set of corpus.sets.filter((s: any) => !s.partial)) {
      const { scene } = buildPost(toDraft(set));
      const qa = checkScene(scene, kit).filter((f) => f.severity === "error");
      expect({ set: set.id, qa }).toEqual({ set: set.id, qa: [] });
    }
  });

  it("rejects a carousel without a closing question", () => {
    const d: PostDraft = { format: "story-carousel", sources: ["On3"], slides: [
      { role: "cover", hook: "BIG NEWS TODAY", photo: ph },
      { role: "story", headline: "THE DEAL IS DONE", detail: "THE SCHOOL ANNOUNCED A NEW FOUR-GAME SERIES THAT STARTS IN 2030 AT THE COLISEUM", photo: ph },
      { role: "story", headline: "WHAT IT MEANS", detail: "THE SERIES REPLACES A PLANNED MATCHUP THAT WAS ON THE BOOKS FOR LATER IN THE DECADE", photo: ph },
      { role: "closer", form: "headline", headline: "THAT IS THE STORY", photo: ph },
    ] };
    expect(validatePost(d).map((i) => i.code)).toContain("CLOSER_NOT_QUESTION");
  });

  it("rejects unhedged allegations and copy that runs long", () => {
    const d: PostDraft = { format: "news-set", sources: ["ESPN"], slides: [
      { role: "story", headline: "COACH FIRED AND ARRESTED OVER THE WEEKEND IN TOWN", detail: "THE COACH WAS FIRED AND ARRESTED AFTER THREATENING A STAFF MEMBER AT HER HOUSE", photo: ph },
      { role: "story", headline: "NEXT STEPS", detail: "THE ATHLETIC DIRECTOR WILL NAME AN INTERIM COACH BEFORE THE BOWL GAME THIS MONTH", photo: ph },
      { role: "story", headline: "THE SEARCH", detail: "THE SCHOOL HAS NOT SAID WHEN A PERMANENT HIRE WILL BE ANNOUNCED OR WHO IS IN THE MIX", photo: ph },
    ] };
    const codes = validatePost(d).map((i) => i.code);
    expect(codes).toContain("UNHEDGED_ALLEGATION");
    expect(codes).toContain("LENGTH_WORDS");
  });

  it("requires sources when slides state facts", () => {
    const set = corpus.sets.find((s: any) => s.id === "coaches-poll");
    const d = { ...toDraft(set), sources: [] };
    expect(validatePost(d).map((i) => i.code)).toContain("NO_SOURCES");
    expect(validatePost(toDraft(set)).map((i) => i.code)).toContain("VERIFY_NUMBERS");
  });

  it("formats without examples cannot be produced yet", () => {
    expect(FORMATS["tweet-card"].status).toBe("needs-examples");
    const d: PostDraft = { format: "tweet-card", sources: [], slides: [{ role: "closer", form: "headline", headline: "WHO WINS THIS ONE?", photo: ph }] };
    expect(() => buildPost(d)).toThrow(/needs reference examples/);
  });
});

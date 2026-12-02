import { storyCarousel, type Photo, type SlideSpec } from "../../templates/cfb-university";
import type { Scene } from "../../lib/render/scene";

/**
 * CFB University post formats, derived from 29 published graphics
 * (src/brands/cfb-university/reference-copy.json). The Content Strategy agent picks a format;
 * the Copywriting agent fills it; validatePost() enforces the brand's measured copy limits
 * before anything is rendered.
 *
 * Measured from the references (words / characters):
 *   cover hook   3-6 words, 15-27 chars         story headline 2-6 words, 16-30 chars
 *   story detail 12-38 words, 76-206 chars      closer         always a question
 */

export type Role = "cover" | "story" | "closer";
export type CloserForm = "headline" | "headline+detail" | "detail";
export type PhotoLayout = "photo" | "strips" | "announcement-graphic";

export interface FormatSpec {
  id: string;
  name: string;
  status: "observed" | "needs-examples";
  purpose: string;
  structure: { min: number; max: number; sequence: string };
  evidence: string[];
}

export const FORMATS: Record<string, FormatSpec> = {
  "story-carousel": {
    id: "story-carousel", name: "Story carousel", status: "observed",
    purpose: "Explain a developing story in beats and end on a debate. The brand's main format.",
    structure: { min: 4, max: 5, sequence: "cover, 2-3 story slides, closer question" },
    evidence: ["michigan-drama", "jeremiah-smith-bama", "fsu-trapped", "g5-farm-system", "usc-notre-dame"],
  },
  "news-set": {
    id: "news-set", name: "News set", status: "observed",
    purpose: "Break down one release (a poll, a ranking, an announcement): the lead, the surprise, the snub.",
    structure: { min: 3, max: 4, sequence: "3-4 story slides from one named source; closer optional" },
    evidence: ["coaches-poll"],
  },
  "single-question": {
    id: "single-question", name: "Single debate question", status: "observed",
    purpose: "One photo, one question built to drive comments.",
    structure: { min: 1, max: 1, sequence: "one closer slide, headline form" },
    evidence: ["salary-cap"],
  },
  "tweet-card": {
    id: "tweet-card", name: "Tweet / video-photo card", status: "needs-examples",
    purpose: "A news post or quote shown as a card. Seen only as a template name (CFB TWEET VIDPHOTO TEMP); layout not yet known.",
    structure: { min: 1, max: 1, sequence: "unknown" },
    evidence: [],
  },
  "reel": {
    id: "reel", name: "Reel", status: "needs-examples",
    purpose: "Short-form video. Phase 6; no reel examples received yet.",
    structure: { min: 1, max: 1, sequence: "unknown" },
    evidence: [],
  },
};

export const LIMITS = {
  hook: { words: [2, 6], chars: 30 },
  headline: { words: [2, 6], chars: 32 },
  detail: { words: [10, 40], chars: 215 },
  closerHeadline: { words: [2, 10], chars: 60 },
  closerDetail: { words: [10, 30], chars: 160 },
} as const;

export type PostSlide =
  | { role: "cover"; hook: string; photo: Photo | Photo[]; layout?: PhotoLayout }
  | { role: "story"; headline?: string; detail?: string; photo: Photo | Photo[]; layout?: PhotoLayout }
  | { role: "closer"; form: CloserForm; headline?: string; detail?: string; photo: Photo | Photo[]; layout?: PhotoLayout };

export interface PostDraft {
  format: keyof typeof FORMATS;
  /** Named sources behind the facts (outlet, release, quote). Required whenever a slide states a fact. */
  sources: string[];
  slides: PostSlide[];
}

export interface Issue { slide?: number; code: string; severity: "error" | "warning"; message: string }

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const LEGAL = /\b(fired|arrest|arrested|charged|indicted|accused|investigat\w*|suspended|lawsuit|sued|misconduct|assault)\b/i;
const HEDGE = /\b(alleged|allegedly|reportedly|according to|reports?)\b/i;
const NUMBER = /(\d|\$|%)/;

function checkText(i: number, what: string, text: string | undefined, lim: { words: readonly number[]; chars: number }, out: Issue[]) {
  if (!text) return;
  const n = words(text);
  if (n < lim.words[0] || n > lim.words[1]) {
    out.push({ slide: i, code: "LENGTH_WORDS", severity: "error", message: `${what} has ${n} words; brand range is ${lim.words[0]}-${lim.words[1]}` });
  }
  if (text.length > lim.chars) {
    out.push({ slide: i, code: "LENGTH_CHARS", severity: "error", message: `${what} is ${text.length} characters; brand max is ${lim.chars}` });
  }
  if (/[a-z]/.test(text) && text !== text.toUpperCase()) {
    // rendering uppercases anyway; flag so stored copy matches what is published
    out.push({ slide: i, code: "NOT_UPPERCASE", severity: "warning", message: `${what} is not stored in caps` });
  }
}

export function validatePost(post: PostDraft): Issue[] {
  const out: Issue[] = [];
  const fmt = FORMATS[post.format];
  if (!fmt) return [{ code: "UNKNOWN_FORMAT", severity: "error", message: `Unknown format ${post.format}` }];
  if (fmt.status !== "observed") out.push({ code: "FORMAT_NOT_READY", severity: "error", message: `${fmt.name} needs reference examples before it can be produced` });

  const n = post.slides.length;
  if (n < fmt.structure.min || n > fmt.structure.max) {
    out.push({ code: "SLIDE_COUNT", severity: "error", message: `${fmt.name} takes ${fmt.structure.min}-${fmt.structure.max} slides; got ${n}` });
  }

  const roles = post.slides.map((s) => s.role);
  if (post.format === "story-carousel") {
    if (roles[0] !== "cover") out.push({ slide: 0, code: "STRUCTURE", severity: "error", message: "Story carousels open with a cover hook" });
    if (roles[n - 1] !== "closer") out.push({ slide: n - 1, code: "STRUCTURE", severity: "error", message: "Story carousels end on a closer question" });
    roles.slice(1, -1).forEach((r, k) => { if (r !== "story") out.push({ slide: k + 1, code: "STRUCTURE", severity: "error", message: "Middle slides are story beats" }); });
  }
  if (post.format === "news-set" && roles.some((r, k) => r === "cover" || (r === "closer" && k !== n - 1))) {
    out.push({ code: "STRUCTURE", severity: "error", message: "News sets are story slides with at most a closing question" });
  }
  if (post.format === "single-question" && (roles[0] !== "closer" || (post.slides[0] as any).form !== "headline")) {
    out.push({ slide: 0, code: "STRUCTURE", severity: "error", message: "A single question is one closer in headline form" });
  }

  let states = false;
  post.slides.forEach((s, i) => {
    if (s.role === "cover") {
      checkText(i, "Cover hook", s.hook, LIMITS.hook, out);
    } else if (s.role === "story") {
      if (!s.headline && !s.detail) out.push({ slide: i, code: "EMPTY", severity: "error", message: "Story slide has no copy" });
      if (!s.headline) out.push({ slide: i, code: "NO_HEADLINE", severity: "warning", message: "Brand prefers a headline on story slides (owner decision on the Iowa slide)" });
      checkText(i, "Headline", s.headline, LIMITS.headline, out);
      checkText(i, "Detail", s.detail, LIMITS.detail, out);
      if (s.detail) states = true;
    } else {
      const q = s.form === "detail" ? s.detail : s.headline;
      if (!q) out.push({ slide: i, code: "EMPTY", severity: "error", message: "Closer has no question" });
      else if (!q.trim().endsWith("?")) out.push({ slide: i, code: "CLOSER_NOT_QUESTION", severity: "error", message: "Closers end on a debate question" });
      if (s.form === "detail") checkText(i, "Closer", s.detail, LIMITS.closerDetail, out);
      else checkText(i, "Closer", s.headline, LIMITS.closerHeadline, out);
      if (s.form === "headline+detail") { checkText(i, "Closer detail", s.detail, LIMITS.detail, out); if (s.detail) states = true; }
    }
    const all = [(s as any).hook, (s as any).headline, (s as any).detail].filter(Boolean).join(" ");
    if (LEGAL.test(all) && !HEDGE.test(all)) {
      out.push({ slide: i, code: "UNHEDGED_ALLEGATION", severity: "error", message: "Misconduct or legal claims must be hedged (alleged / reportedly / according to)" });
    }
    if (NUMBER.test((s as any).detail ?? "") ) {
      out.push({ slide: i, code: "VERIFY_NUMBERS", severity: "warning", message: "Contains figures: fact-check must match each one to a named source" });
    }
  });

  if (states && post.sources.length === 0) {
    out.push({ code: "NO_SOURCES", severity: "error", message: "Story copy states facts but no sources are attached" });
  }
  return out;
}

/** Validate, then turn a draft into a renderable scene. Throws on errors so nothing off-brand renders. */
export function buildPost(post: PostDraft): { scene: Scene; warnings: Issue[] } {
  const issues = validatePost(post);
  const errors = issues.filter((x) => x.severity === "error");
  if (errors.length) {
    throw new Error("Post does not meet the brand format:\n" + errors.map((e) => `- ${e.slide ?? "post"}: ${e.message}`).join("\n"));
  }
  const specs: SlideSpec[] = post.slides.map((s) =>
    s.role === "cover" ? { kind: "cover", photo: s.photo, hook: s.hook }
      : s.role === "story" ? { kind: "story", photo: s.photo, headline: s.headline, detail: s.detail }
      : { kind: "question", photo: s.photo, question: (s.form === "detail" ? s.detail : s.headline)!, detail: s.form === "headline+detail" ? s.detail : undefined, form: s.form });
  return { scene: storyCarousel(specs), warnings: issues };
}

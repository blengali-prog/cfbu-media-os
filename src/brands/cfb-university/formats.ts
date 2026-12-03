import { storyCarousel, type Photo, type SlideSpec } from "../../templates/cfb-university";
import { tweetCardPost, stripEmoji, type TweetCardOptions } from "../../templates/cfb-tweet-card";
import { top25Grid, watchList, type Top25Options, type WatchListOptions } from "../../templates/cfb-rankings";
import { stripMarkup } from "../../lib/render/fit";
import { TEAMS } from "./teams";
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
    id: "story-carousel", name: "Story carousel (house, dark Anton)", status: "observed",
    purpose: "Explain a developing story in beats and end on a debate. 18 of 108 sampled posts (Sep-Dec 2026).",
    structure: { min: 4, max: 6, sequence: "cover, 2-4 story slides (headline+detail or one paragraph, one [[lime]] phrase), closer question" },
    evidence: ["michigan-drama", "jeremiah-smith-bama", "fsu-trapped", "g5-farm-system", "usc-notre-dame", "ig:DesTMTzFSze", "ig:DdZW3WtiEvM", "ig:DfQIkpulVI7"],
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
    id: "tweet-card", name: "Tweet card (white)", status: "observed",
    purpose: "Breaking news, reactions and hot takes in a post's voice: sentence-case text over one media band. 25 of 108 sampled posts, the most common design.",
    structure: { min: 1, max: 3, sequence: "1 card, or 2-3 cards each with its own line; plain (no header) or branded (own account header)" },
    evidence: ["ig:DgN7RnLkXkE", "ig:DgbPUQ_jS8D", "ig:Dc7qEs5kd11", "ig:DeiNqG9DA8N", "ig:DenHt-kDW1G", "ig:DfvGXyllXWZ"],
  },
  "rankings-top25": {
    id: "rankings-top25", name: "Top 25 rankings grid", status: "observed",
    purpose: "The brand's own weekly Top 25: 5x5 team tiles, built to start arguments in the comments.",
    structure: { min: 1, max: 1, sequence: "one image: kicker, TOP 25 RANKINGS, 25 tiles, week label + handle" },
    evidence: ["ig:DdRQqlQiM4q", "ig:DdjCeONqxT0", "ig:DeHDO3rCVWJ", "ig:DgXTt5SB2O2"],
  },
  "rankings-watch": {
    id: "rankings-watch", name: "Top 10 watch list", status: "observed",
    purpose: "Weekly player list (Heisman Watch): 10 ranked rows and a featured player photo.",
    structure: { min: 1, max: 1, sequence: "one image: kicker, two-line title, 10 rows, FEATURED tag" },
    evidence: ["ig:DfpbOcYiBVj", "ig:DgNl6zJB5TU"],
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

const words = (s: string) => stripMarkup(s).trim().split(/\s+/).filter(Boolean).length;
const LEGAL = /\b(fired|arrest|arrested|charged|indicted|accused|investigat\w*|suspended|lawsuit|sued|misconduct|assault)\b/i;
const HEDGE = /\b(alleged|allegedly|reportedly|according to|reports?)\b/i;
const NUMBER = /(\d|\$|%)/;

function checkText(i: number, what: string, text: string | undefined, lim: { words: readonly number[]; chars: number }, out: Issue[]) {
  if (!text) return;
  const n = words(text);
  if (n < lim.words[0] || n > lim.words[1]) {
    out.push({ slide: i, code: "LENGTH_WORDS", severity: "error", message: `${what} has ${n} words; brand range is ${lim.words[0]}-${lim.words[1]}` });
  }
  if (stripMarkup(text).length > lim.chars) {
    out.push({ slide: i, code: "LENGTH_CHARS", severity: "error", message: `${what} is ${stripMarkup(text).length} characters; brand max is ${lim.chars}` });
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

/* ---------- Tweet cards ---------- */

export const TWEET_LIMITS = { words: [3, 60], chars: 340, capsWords: 2 } as const;

export interface TweetCardDraft { sources: string[]; cards: TweetCardOptions[] }

export function validateTweetCard(d: TweetCardDraft): Issue[] {
  const out: Issue[] = [];
  if (d.cards.length < 1 || d.cards.length > 3) out.push({ code: "SLIDE_COUNT", severity: "error", message: "Tweet card posts are 1-3 cards" });
  d.cards.forEach((c, i) => {
    const n = words(c.text);
    if (n < TWEET_LIMITS.words[0] || n > TWEET_LIMITS.words[1]) out.push({ slide: i, code: "LENGTH_WORDS", severity: "error", message: `Card text has ${n} words; brand range is ${TWEET_LIMITS.words[0]}-${TWEET_LIMITS.words[1]}` });
    if (c.text.length > TWEET_LIMITS.chars) out.push({ slide: i, code: "LENGTH_CHARS", severity: "error", message: `Card text is ${c.text.length} characters; max ${TWEET_LIMITS.chars}` });
    if (c.text === c.text.toUpperCase() && /[A-Z]{4}/.test(c.text) && n > 6) out.push({ slide: i, code: "ALL_CAPS", severity: "warning", message: "Tweet cards are sentence case; CAPS only for an emphasis word" });
    const caps = (c.text.match(/\b[A-Z]{3,}\b/g) ?? []).filter((w) => !/^(CFP|SEC|ACC|NFL|NCAA|USC|LSU|BYU|SMU|UCLA|TCU|UCF|ESPN|AP|QB|RB|WR|TE|TD|TDS|HC|OC|DC|NIL)$/.test(w));
    if (caps.length > TWEET_LIMITS.capsWords) out.push({ slide: i, code: "TOO_MANY_CAPS", severity: "warning", message: `${caps.length} CAPS emphasis words; the brand uses 1-2` });
    if (stripEmoji(c.text) !== c.text) out.push({ slide: i, code: "EMOJI_DROPPED", severity: "warning", message: "Emoji are not rendered on the card yet; keep them for the caption" });
    if (LEGAL.test(c.text) && !HEDGE.test(c.text)) out.push({ slide: i, code: "UNHEDGED_ALLEGATION", severity: "error", message: "Misconduct or legal claims must be hedged (alleged / reportedly / according to)" });
    if (NUMBER.test(c.text)) out.push({ slide: i, code: "VERIFY_NUMBERS", severity: "warning", message: "Contains figures: fact-check must match each one to a named source" });
  });
  if (d.sources.length === 0) out.push({ code: "NO_SOURCES", severity: "error", message: "Tweet cards report news; attach the source" });
  return out;
}

export function buildTweetCard(d: TweetCardDraft): { scene: Scene; warnings: Issue[] } {
  const issues = validateTweetCard(d);
  const errors = issues.filter((x) => x.severity === "error");
  if (errors.length) throw new Error("Card does not meet the brand format:\n" + errors.map((e) => `- ${e.slide ?? "post"}: ${e.message}`).join("\n"));
  return { scene: tweetCardPost(d.cards), warnings: issues };
}

/* ---------- Rankings ---------- */

export function validateRankings(o: { top25?: Top25Options; watch?: WatchListOptions }): Issue[] {
  const out: Issue[] = [];
  if (o.top25) {
    const t = o.top25.teams;
    if (t.length !== 25) out.push({ code: "COUNT", severity: "error", message: `Top 25 needs 25 teams, got ${t.length}` });
    if (new Set(t).size !== t.length) out.push({ code: "DUPLICATE_TEAM", severity: "error", message: "A team appears twice in the Top 25" });
    t.filter((s) => !TEAMS[s]).forEach((s) => out.push({ code: "UNKNOWN_TEAM", severity: "error", message: `Unknown team ${s}` }));
    if (!o.top25.label.trim()) out.push({ code: "NO_LABEL", severity: "error", message: "Footer label (e.g. WEEK 3) is required" });
    if (/FINAL/i.test(o.top25.label)) out.push({ code: "CHECK_LABEL", severity: "warning", message: "Label says FINAL: confirm this is the final poll (a FINAL POLL label once ran in September)" });
  }
  if (o.watch) {
    const r = o.watch.rows;
    if (r.length !== 10) out.push({ code: "COUNT", severity: "error", message: `Watch list needs 10 rows, got ${r.length}` });
    if (new Set(r.map((x) => x.name.toLowerCase())).size !== r.length) out.push({ code: "DUPLICATE_PLAYER", severity: "error", message: "A player appears twice" });
    r.filter((x) => !TEAMS[x.team]).forEach((x) => out.push({ code: "UNKNOWN_TEAM", severity: "error", message: `Unknown team ${x.team}` }));
    const feat = o.watch.featured.caption.toUpperCase();
    if (!r.some((x) => feat.includes(x.name.toUpperCase()))) out.push({ code: "FEATURED_NOT_LISTED", severity: "warning", message: "Featured player is not one of the 10 rows" });
  }
  return out;
}

export function buildRankings(o: { top25?: Top25Options; watch?: WatchListOptions }): { scene: Scene; warnings: Issue[] } {
  const issues = validateRankings(o);
  const errors = issues.filter((x) => x.severity === "error");
  if (errors.length) throw new Error("Ranking graphic is invalid:\n" + errors.map((e) => `- ${e.message}`).join("\n"));
  const slides = [...(o.top25 ? [top25Grid(o.top25)] : []), ...(o.watch ? [watchList(o.watch)] : [])];
  return { scene: { slides }, warnings: issues };
}

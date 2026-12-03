import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { BrandKit, Layer, Scene, Slide } from "../lib/render/scene";

/**
 * CFB University brand kit and layout builders, matched to Brand DNA v1
 * (src/brands/cfb-university/brand-dna.v1.json), measured from 12 published graphics:
 *   1080x1440 canvas, full-bleed licensed photo, fade into a #1E1E1F panel,
 *   white all-caps centered text, wordmark top-left except on covers.
 * Lime keyword highlight: wrap a phrase in [[double brackets]] in any headline or detail
 * ("NOTRE DAME NEGOTIATED [[PROTECTED PLAYOFF ACCESS]] INTO..."). One phrase per slide is the norm.
 * Fonts match the template: Anton for all slide text, Norwester for the @COLLEGEFOOTBALL handle
 * (both confirmed by the owner, 2026-12-01).
 */

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const font = (pkg: string, file: string) => readFileSync(require.resolve(`${pkg}/files/${file}`));
const dataUri = (path: string) => `data:image/png;base64,${readFileSync(join(root, path)).toString("base64")}`;

export const W = 1080, H = 1440;
const PANEL_TOP = 960;          // solid panel from here (about 67%)
const FADE_TOP = 640;           // photo starts dissolving here (about 44%)
const SIDE = 24;                // text margin; headlines fill about 95% of width
const LOGO = { x: 30, y: 60, w: 180, h: Math.round(180 / 1.758) };   // re-measured on 3:4 story slides

export function cfbUniversityKit(): BrandKit {
  return {
    palette: { panel: "#1E1E1F", text: "#FAFAFA", lime: "#BAF801", silver: "#C9CED6", muted: "#A7ACB3" },
    fonts: [
      { name: "Anton", weight: 400, data: font("@fontsource/anton", "anton-latin-400-normal.woff") },
      { name: "Norwester", weight: 400, data: font("@fontsource/norwester", "norwester-latin-400-normal.woff") }, // @COLLEGEFOOTBALL handle
    ],
    safeMargin: 24,
  };
}

export interface Photo { src: string; assetId: string; focusX?: number; focusY?: number }

let logoSrc: string | null = null, grainSrc: string | null = null;
const logo = (): Layer => ({
  id: "logo", type: "image", x: LOGO.x, y: LOGO.y, w: LOGO.w, h: LOGO.h, fit: "contain", role: "logo",
  src: (logoSrc ??= dataUri("assets/brands/cfb-university/logo.png")), aiGenerated: false, opacity: 1, focusX: 0.5, focusY: 0.5,
});
const grain = (): Layer => ({
  id: "grain", type: "image", x: 0, y: 0, w: W, h: H, fit: "cover", role: "illustration",
  src: (grainSrc ??= dataUri("assets/brands/cfb-university/grain.png")), aiGenerated: false, opacity: 0.035, focusX: 0.5, focusY: 0.5,
});

/** Vertical photo strips (several players side by side), staggered like the brand's G5 closer. */
function strips(photos: Photo[]): Layer[] {
  const n = photos.length, gap = 12, side = 34, w = (W - 2 * side - gap * (n - 1)) / n;
  return photos.map((p, i): Layer => ({
    id: `photo-${i + 1}`, type: "image", x: Math.round(side + i * (w + gap)), y: i % 2 ? 200 : 220, w: Math.round(w),
    h: PANEL_TOP + 30 - (i % 2 ? 200 : 220), fit: "cover", role: "illustration", src: p.src, assetId: p.assetId,
    aiGenerated: false, opacity: 1, focusX: p.focusX ?? 0.5, focusY: p.focusY ?? 0.25,
  }));
}

/** Photo (or photo strips), fade and panel shared by every slide. */
function base(photo: Photo | Photo[]): Layer[] {
  if (Array.isArray(photo)) {
    return [
      ...strips(photo),
      { id: "fade", type: "fade", x: 0, y: FADE_TOP + 120, w: W, h: PANEL_TOP - FADE_TOP - 120, color: "token:panel", fromOpacity: 0, toOpacity: 1 },
      { id: "panel", type: "shape", x: 0, y: PANEL_TOP, w: W, h: H - PANEL_TOP, fill: "token:panel", opacity: 1, radius: 0 },
    ];
  }
  return [
    { id: "photo", type: "image", x: 0, y: 0, w: W, h: PANEL_TOP + 80, fit: "cover", role: "photo", src: photo.src,
      assetId: photo.assetId, aiGenerated: false, opacity: 1, focusX: photo.focusX ?? 0.5, focusY: photo.focusY ?? 0.3 },
    { id: "fade", type: "fade", x: 0, y: FADE_TOP, w: W, h: PANEL_TOP - FADE_TOP, color: "token:panel", fromOpacity: 0, toOpacity: 1 },
    { id: "panel", type: "shape", x: 0, y: PANEL_TOP, w: W, h: H - PANEL_TOP, fill: "token:panel", opacity: 1, radius: 0 },
  ];
}

/** Brand typography uses curly apostrophes and quotes (CAN’T, “NO CHANCE”). */
export const smartQuotes = (t: string) =>
  t.replace(/(\w)'(\w)/g, "$1\u2019$2").replace(/'/g, "\u2019").replace(/"([^"]*)"/g, "\u201C$1\u201D");

const text = (id: string, t: string, y: number, h: number, o: Partial<Extract<Layer, { type: "text" }>>): Layer => ({
  id, type: "text", x: SIDE, y, w: W - 2 * SIDE, h, text: smartQuotes(t), font: "Anton", weight: 400, size: 140, color: "token:text",
  align: "center", lineHeight: 1.0, uppercase: true, letterSpacing: 0, role: "body", highlightColor: "token:lime", ...o,
});

/** Cover: big hook, SWIPE marker (top-right by default; some covers use top-left), handle, no wordmark. */
export function coverSlide(photo: Photo | Photo[], hook: string, swipe: "left" | "right" = "right"): Slide {
  return {
    width: W, height: H, background: { type: "solid", color: "token:panel" },
    layers: [
      ...base(photo),
      text("swipe", "SWIPE >>>", 60, 80, swipe === "right"
        ? { x: 700, w: 340, size: 60, maxLines: 1, align: "right", role: "label" }
        : { x: 40, w: 340, size: 60, maxLines: 1, align: "left", role: "label" }),
      text("hook", hook, 880, 450, { size: 260, minSize: 130, maxLines: 2, lineHeight: 0.9, letterSpacing: -1, role: "headline" }),
      text("handle", "@COLLEGEFOOTBALL", 1350, 36, { size: 25, letterSpacing: 7.5, role: "credit", font: "Norwester" }),
      grain(),
    ],
  };
}

/** Story slide: one-line headline filling the width plus detail, or detail only. */
export function storySlide(photo: Photo | Photo[], content: { headline?: string; detail?: string }): Slide {
  const layers: Layer[] = [...base(photo), logo()];
  if (content.headline && content.detail) {
    layers.push(text("headline", content.headline, 965, 180, { size: 190, minSize: 80, maxLines: 1, letterSpacing: -1, role: "headline" }));
    layers.push(text("detail", content.detail, 1140, 250, { size: 66, minSize: 40, maxLines: 5, lineHeight: 1.0, letterSpacing: -0.5 }));
  } else if (content.detail) {
    // Paragraph-only story (most common in the 3:4 era): starts higher, lines ~82px, about 92% width.
    layers.push(text("detail", content.detail, 890, 480, { x: 40, w: W - 80, size: 82, minSize: 44, maxLines: 6, lineHeight: 1.0, letterSpacing: -0.5 }));
  } else if (content.headline) {
    layers.push(text("headline", content.headline, 975, 400, { size: 200, minSize: 90, maxLines: 3, lineHeight: 0.98, letterSpacing: -1, role: "headline" }));
  }
  layers.push(grain());
  return { width: W, height: H, background: { type: "solid", color: "token:panel" }, layers };
}

/**
 * Closer, in the three forms the brand uses:
 *  - "headline": the question alone, big (IS MICHIGAN ABOUT TO BOUNCE BACK UNDER WHITTINGHAM?)
 *  - "headline+detail": question headline plus context (IS FSU STUCK IN THE ACC? + detail)
 *  - "detail": a longer question set at detail size, no headline (BUT IF EVERY BREAKOUT G5 STAR...)
 */
export function questionSlide(photo: Photo | Photo[], question: string, opts: { detail?: string; form?: "headline" | "headline+detail" | "detail" } = {}): Slide {
  const form = opts.form ?? (opts.detail ? "headline+detail" : "headline");
  if (form === "detail") return storySlide(photo, { detail: question });
  if (form === "headline+detail") return storySlide(photo, { headline: question, detail: opts.detail });
  return storySlide(photo, { headline: question });
}

export type SlideSpec =
  | { kind: "cover"; photo: Photo | Photo[]; hook: string; swipe?: "left" | "right" }
  | { kind: "story"; photo: Photo | Photo[]; headline?: string; detail?: string }
  | { kind: "question"; photo: Photo | Photo[]; question: string; detail?: string; form?: "headline" | "headline+detail" | "detail" };

export function storyCarousel(slides: SlideSpec[]): Scene {
  return {
    slides: slides.map((s) =>
      s.kind === "cover" ? coverSlide(s.photo, s.hook, s.swipe)
        : s.kind === "question" ? questionSlide(s.photo, s.question, s)
        : storySlide(s.photo, s)),
  };
}

/** A no-claims demo used by tests: a flat placeholder "photo" registered as a library asset. */
export function demoPhoto(): Photo {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1040"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a4656"/><stop offset="1" stop-color="#1c232d"/></linearGradient></defs><rect width="1080" height="1040" fill="url(#g)"/></svg>`;
  return { src: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, assetId: "demo-placeholder" };
}

export const demoCarousel: Scene = storyCarousel([
  { kind: "cover", photo: demoPhoto(), hook: "Best rivalry week ever?" },
  { kind: "story", photo: demoPhoto(), headline: "The rules", detail: "Pick one rivalry weekend from any season. Defend it in one sentence. Best answer gets pinned." },
  { kind: "question", photo: demoPhoto(), question: "Which week are you taking?" },
]);

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { BrandKit, Layer, Scene, Slide, TextLayer } from "../lib/render/scene";
import { fitText, measurer } from "../lib/render/fit";
import type { Photo } from "./cfb-university";

/**
 * CFB University tweet card: the brand's second design system, used on about a quarter of
 * posts (Sep-Dec 2026 sample). Measured from 25 published cards:
 *   - white 1080x1350 (4:5) canvas, no Anton, no charcoal panel, no SWIPE
 *   - sentence-case tweet text in a plain sans, CAPS only for one emphasis word ("BENCHED")
 *   - one full-width media band (a 16:9 broadcast still or photo) under the text
 *   - two forms:
 *       "plain"   (most common since October): no header, text sits just above the media band
 *       "branded": a post header from the brand's own account (round logo avatar,
 *                  "College Football" + verified badge, grey "@CollegeFootball"), text, then media
 * Only the brand's own identity is ever drawn as a post header. Third-party posts are shown as
 * real screenshots from the asset library, never rebuilt.
 */

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const font = (file: string) => readFileSync(require.resolve(`@fontsource/inter/files/${file}`));
const dataUri = (path: string) => `data:image/png;base64,${readFileSync(join(root, path)).toString("base64")}`;

export const TW = 1080, TH = 1350;
const SIDE = 84;                      // text inset, measured 0.078 of width
const INK = "#161616", GREY = "#767676", BLUE = "#1D9BF0";

export function tweetCardKit(): BrandKit {
  return {
    palette: { paper: "#FFFFFF", ink: INK, grey: GREY, blue: BLUE, black: "#000000" },
    fonts: [
      { name: "Inter", weight: 400, data: font("inter-latin-400-normal.woff") },
      { name: "Inter", weight: 700, data: font("inter-latin-700-normal.woff") },
      { name: "Anton", weight: 400, data: readFileSync(require.resolve("@fontsource/anton/files/anton-latin-400-normal.woff")) },
    ],
    safeMargin: 24,
  };
}

const badgeSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="${BLUE}" d="M22.25 12c0-1.43-.88-2.67-2.19-3.34.46-1.39.2-2.9-.81-3.91s-2.52-1.27-3.91-.81c-.66-1.31-1.91-2.19-3.34-2.19s-2.67.88-3.33 2.19c-1.4-.46-2.91-.2-3.92.81s-1.26 2.52-.8 3.91C2.63 9.33 1.75 10.57 1.75 12s.88 2.67 2.19 3.34c-.46 1.39-.2 2.9.81 3.91s2.52 1.26 3.91.81c.67 1.31 1.91 2.19 3.34 2.19s2.68-.88 3.34-2.19c1.39.46 2.9.2 3.91-.81s1.27-2.52.81-3.91c1.31-.67 2.19-1.91 2.19-3.34z"/><path fill="#fff" d="M10.54 16.2l-3.6-3.6 1.4-1.4 2.2 2.2 5.2-5.2 1.4 1.4z"/></svg>`;
const BADGE = `data:image/svg+xml;base64,${Buffer.from(badgeSvg).toString("base64")}`;

export interface TweetCardOptions {
  form?: "plain" | "branded";
  /** Sentence case as written; CAPS for emphasis words. Blank lines (\n\n) separate paragraphs. */
  text: string;
  media: Photo;
  /** Width / height of the media band. 16:9 is the default broadcast still; "fill" runs to the bottom edge. */
  mediaAspect?: number | "fill";
  bold?: boolean;
}

const body = (o: TweetCardOptions, y: number, h: number, size: number): TextLayer => ({
  id: "text", type: "text", x: SIDE, y, w: TW - 2 * SIDE, h, text: o.text, font: "Inter", weight: o.bold ? 700 : 400,
  size, minSize: 28, color: "token:ink", align: "left", valign: "top", lineHeight: o.bold ? 1.4 : 1.55, maxLines: 9,
  uppercase: false, letterSpacing: -0.4, role: "body",
});

/** Height the text will actually take, so the media band can sit right under it. */
function textHeight(layer: TextLayer, kit: BrandKit) {
  const fit = fitText(layer, kit);
  return { h: Math.ceil(fit.lines.length * fit.size * layer.lineHeight), fit };
}

/** Emoji need a color-emoji font the renderer doesn't bundle yet, so they are dropped from the card text. */
export const stripEmoji = (t: string) => t.replace(/[\p{Extended_Pictographic}\u200D\uFE0F]/gu, "").replace(/[ \t]+$/gm, "");

export function tweetCardSlide(input: TweetCardOptions, kit = tweetCardKit()): Slide {
  const o = { ...input, text: stripEmoji(input.text) };
  const form = o.form ?? "plain";
  const layers: Layer[] = [];
  const aspect = o.mediaAspect ?? 16 / 9;
  const GAP = form === "branded" ? 36 : 40;
  let textTop: number, mediaTop: number;

  if (form === "branded") {
    const AV = { x: 66, y: 34, d: 124 };
    const name: TextLayer = { id: "name", type: "text", x: 206, y: 50, w: 600, h: 58, text: "College Football", font: "Inter", weight: 700,
      size: 47, color: "token:ink", align: "left", valign: "middle", lineHeight: 1.1, uppercase: false, letterSpacing: -0.6, role: "label", maxLines: 1 };
    name.w = Math.ceil(measurer(name, kit)(name.text, 47)) + 4;
    layers.push(
      { id: "avatar", type: "shape", x: AV.x, y: AV.y, w: AV.d, h: AV.d, fill: "token:black", opacity: 1, radius: AV.d / 2 },
      // the wordmark nearly fills the avatar (about 84% of its width), centered
      { id: "logo", type: "image", x: AV.x + AV.d * 0.08, y: AV.y + (AV.d - (AV.d * 0.84) / 1.758) / 2, w: AV.d * 0.84, h: (AV.d * 0.84) / 1.758, fit: "contain", role: "logo",
        src: dataUri("assets/brands/cfb-university/logo.png"), aiGenerated: false, opacity: 1, focusX: 0.5, focusY: 0.5 },
      name,
      { id: "badge", type: "image", x: name.x + name.w + 4, y: 38, w: 26, h: 26, fit: "contain", role: "logo", src: BADGE,
        aiGenerated: false, opacity: 1, focusX: 0.5, focusY: 0.5 },
      { id: "handle", type: "text", x: 207, y: 108, w: 500, h: 36, text: "@CollegeFootball", font: "Inter", weight: 400, size: 27,
        color: "token:grey", align: "left", valign: "middle", lineHeight: 1.1, uppercase: false, letterSpacing: 0, role: "credit", maxLines: 1 },
    );
    textTop = 234;
    const t = body(o, textTop, 420, o.bold ? 37 : 38);
    const { h } = textHeight(t, kit);
    t.h = h + 4;
    layers.push(t);
    mediaTop = textTop + h + GAP;
  } else {
    // Plain cards anchor the media band low (bottom at ~75% of the canvas); the text grows upward.
    const mediaH = aspect === "fill" ? 0 : Math.round(TW / aspect);
    const MEDIA_BOTTOM = 1034;
    const t = body(o, 0, 560, 35);
    const { h } = textHeight(t, kit);
    mediaTop = aspect === "fill" ? Math.max(320, 70 + h + GAP) : MEDIA_BOTTOM - mediaH;
    textTop = mediaTop - GAP - h;
    if (textTop < 70) { textTop = 70; mediaTop = 70 + h + GAP; }
    t.y = textTop; t.h = h + 4;
    layers.push(t);
  }

  const mediaH = aspect === "fill" ? TH - mediaTop : Math.min(Math.round(TW / aspect), TH - mediaTop);
  layers.unshift({ id: "media", type: "image", x: 0, y: mediaTop, w: TW, h: mediaH, fit: "cover", role: "illustration",
    src: o.media.src, assetId: o.media.assetId, aiGenerated: false, opacity: 1, focusX: o.media.focusX ?? 0.5, focusY: o.media.focusY ?? 0.4 });
  return { width: TW, height: TH, background: { type: "solid", color: "token:paper" }, layers };
}

/** A card post: usually 1 slide, or 2-3 cards that each carry their own line. */
export function tweetCardPost(cards: TweetCardOptions[], kit = tweetCardKit()): Scene {
  return { slides: cards.map((c) => tweetCardSlide(c, kit)) };
}

import { readFileSync } from "node:fs";
import { extname, isAbsolute, resolve } from "node:path";
import type { BrandKit, Scene } from "../lib/render/scene";
import { checkScene, type Finding } from "../lib/render/checks";
import { cfbUniversityKit, type Photo } from "../templates/cfb-university";
import { tweetCardKit } from "../templates/cfb-tweet-card";
import { rankingsKit } from "../templates/cfb-rankings";
import { buildPost, buildRankings, buildTweetCard, type Issue, type PostSlide } from "../brands/cfb-university/formats";
import { PostSpec, type PhotoRef } from "./spec";

/**
 * Spec -> checked scene. Nothing renders unless the copy passes the brand rules, every photo
 * carries its license details and the caption follows the page's pattern. Errors stop the
 * draft; warnings travel with it to Sami's review.
 */

export const MIN_PHOTO_SIDE = 1080;   // owner rule 2026-12-03: at least 1080x1080

export interface Built { spec: PostSpec; scene: Scene; kit: BrandKit; issues: Issue[]; qa: Finding[] }

/** Width and height from PNG / JPEG / WebP headers, without decoding the image. */
export function imageSize(buf: Buffer): { w: number; h: number } {
  if (buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1], len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      i += 2 + len;
    }
  }
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    const kind = buf.toString("ascii", 12, 16);
    if (kind === "VP8X") return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
    if (kind === "VP8 ") return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
    if (kind === "VP8L") { const b = buf.readUInt32LE(21); return { w: 1 + (b & 0x3fff), h: 1 + ((b >> 14) & 0x3fff) }; }
  }
  throw new Error("Unsupported image format (use JPEG, PNG or WebP)");
}

const MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

/** Stand-in for a photo Sami hasn't dropped in yet: a dark gradient labelled with the image to fetch. */
function pendingPhoto(key: string, ref: PhotoRef): Photo {
  const label = `PHOTO PENDING: ${ref.provider.toUpperCase()} #${ref.imageId}`.replace(/[<&>]/g, "");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1600"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4a5361"/><stop offset="1" stop-color="#262b33"/></linearGradient></defs><rect width="1600" height="1600" fill="url(#g)"/><text x="800" y="560" font-family="sans-serif" font-size="56" fill="#d7dbe0" text-anchor="middle">${label}</text></svg>`;
  return { src: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, assetId: `${ref.provider}:${ref.imageId}`, focusX: 0.5, focusY: 0.3 };
}

export function loadPhoto(key: string, ref: PhotoRef, baseDir: string, issues: Issue[]): Photo {
  if (!ref.file) {
    issues.push({ code: "PHOTO_PENDING", severity: "error", message: `Photo "${key}" is waiting on Sami: ${ref.provider} #${ref.imageId}${ref.link ? ` ${ref.link}` : ""}` });
    return pendingPhoto(key, ref);
  }
  const path = isAbsolute(ref.file) ? ref.file : resolve(baseDir, ref.file);
  const buf = readFileSync(path);
  const { w, h } = imageSize(buf);
  if (Math.min(w, h) < MIN_PHOTO_SIDE) issues.push({ code: "LOW_RES_IMAGE", severity: "error", message: `Photo "${key}" is ${w}x${h}; needs at least ${MIN_PHOTO_SIDE}x${MIN_PHOTO_SIDE}` });
  const mime = MIME[extname(path).toLowerCase()] ?? "image/jpeg";
  return { src: `data:${mime};base64,${buf.toString("base64")}`, assetId: `${ref.provider}:${ref.imageId}`, focusX: ref.focusX, focusY: ref.focusY };
}

/* ---------- Caption ---------- */

const LEGAL = /\b(fired|arrest|arrested|charged|indicted|accused|investigat\w*|suspended|lawsuit|sued|misconduct|assault)\b/i;
const HEDGE = /\b(alleged|allegedly|reportedly|according to|reports?)\b/i;

/**
 * The page's captions (Sep-Dec 2026 sample): a one-line hook (a question or a CAPS statement),
 * 2-4 short paragraphs of the facts, and a closing question for the comments. Emoji sparingly.
 */
export function validateCaption(caption: string): Issue[] {
  const out: Issue[] = [];
  const paras = caption.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (caption.length > 2200) out.push({ code: "CAPTION_LENGTH", severity: "error", message: `Caption is ${caption.length} characters; Instagram allows 2,200` });
  if (paras.length < 3) out.push({ code: "CAPTION_SHAPE", severity: "error", message: "Caption needs a hook line, the facts, and a closing question (3+ paragraphs)" });
  if (paras.length > 7) out.push({ code: "CAPTION_SHAPE", severity: "warning", message: `${paras.length} paragraphs; the page usually uses 3-6` });
  if (paras[0] && paras[0].length > 140) out.push({ code: "CAPTION_HOOK", severity: "warning", message: "Hook line runs long; keep it to one punchy line" });
  if (paras.length && !/\?/.test(paras[paras.length - 1])) out.push({ code: "CAPTION_NO_QUESTION", severity: "error", message: "Captions end on a question for the comments" });
  const emoji = (caption.match(/\p{Extended_Pictographic}/gu) ?? []).length;
  if (emoji > 4) out.push({ code: "CAPTION_EMOJI", severity: "warning", message: `${emoji} emoji; the page uses 0-3` });
  if ((caption.match(/#\w+/g) ?? []).length > 3) out.push({ code: "CAPTION_HASHTAGS", severity: "warning", message: "The page rarely uses hashtags" });
  if (LEGAL.test(caption) && !HEDGE.test(caption)) out.push({ code: "UNHEDGED_ALLEGATION", severity: "error", message: "Caption states a legal or misconduct claim without alleged / reportedly / according to" });
  return out;
}

/* ---------- Build ---------- */

export function buildFromSpec(input: unknown, baseDir = process.cwd()): Built {
  const spec = PostSpec.parse(input);
  const issues: Issue[] = [...validateCaption(spec.caption)];
  if (!spec.sources.length) issues.push({ code: "NO_SOURCES", severity: "error", message: "Every draft needs at least one named source" });

  const photos: Record<string, Photo> = {};
  const photo = (key: string): Photo => {
    if (photos[key]) return photos[key];
    const ref = spec.photos[key];
    if (!ref) throw new Error(`Photo "${key}" is used on a slide but not listed under photos`);
    return (photos[key] = loadPhoto(key, ref, baseDir, issues));
  };

  let scene: Scene, kit: BrandKit;
  const p = spec.post;
  if (p.format === "story-carousel") {
    const slides: PostSlide[] = p.slides.map((s) =>
      s.role === "cover" ? { role: "cover", hook: s.hook, photo: photo(s.photo) }
        : s.role === "story" ? { role: "story", headline: s.headline, detail: s.detail, photo: photo(s.photo) }
        : { role: "closer", form: s.form, headline: s.headline, detail: s.detail, photo: photo(s.photo) });
    const r = buildPost({ format: "story-carousel", sources: spec.sources.map((s) => s.name), slides });
    // the SWIPE side is a layout choice, applied after validation
    p.slides.forEach((s, i) => {
      if (s.role === "cover" && s.swipe === "left") {
        const swipe = r.scene.slides[i].layers.find((l) => l.id === "swipe") as any;
        Object.assign(swipe, { x: 40, align: "left" });
      }
    });
    scene = r.scene; kit = cfbUniversityKit(); issues.push(...r.warnings);
  } else if (p.format === "tweet-card") {
    const r = buildTweetCard({ sources: spec.sources.map((s) => s.name), cards: p.cards.map((c) => ({ ...c, media: photo(c.photo) })) });
    scene = r.scene; kit = tweetCardKit(); issues.push(...r.warnings);
  } else if (p.format === "rankings-top25") {
    const r = buildRankings({ top25: { teams: p.teams, label: p.label, kicker: p.kicker, title: p.title } });
    scene = r.scene; kit = rankingsKit(); issues.push(...r.warnings);
  } else {
    const r = buildRankings({ watch: { kicker: p.kicker, title: p.title, rows: p.rows, featured: { photo: photo(p.featured.photo), caption: p.featured.caption } } });
    scene = r.scene; kit = rankingsKit(); issues.push(...r.warnings);
  }

  const qa = checkScene(scene, kit, { requireLogo: p.format === "story-carousel" });
  return { spec, scene, kit, issues, qa };
}

export const blocking = (b: Pick<Built, "issues" | "qa">) =>
  [...b.issues.filter((i) => i.severity === "error"), ...b.qa.filter((f) => f.severity === "error")];

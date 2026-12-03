import { fitText } from "./fit";
import { resolveColor, Scene, type BrandKit, type Slide, type TextLayer } from "./scene";

/**
 * Deterministic visual QA run on the scene BEFORE any vision-model review:
 * overflow, minimum readable size, WCAG contrast, safe margins, logo presence, AI disclosure.
 */

export type Severity = "error" | "warning";
export interface Finding { slide: number; layer?: string; code: string; severity: Severity; message: string }

const MIN_FONT_PX = 28;           // ~legible on a phone at 1080 px wide
const MIN_CONTRAST_LARGE = 3.0;   // WCAG AA, large text
const MIN_CONTRAST_BODY = 4.5;    // WCAG AA, normal text

export function checkScene(scene: Scene, kit: BrandKit, opts: { requireLogo?: boolean } = {}): Finding[] {
  const findings: Finding[] = [];
  Scene.parse(scene).slides.forEach((slide, i) => findings.push(...checkSlide(slide, i, kit, opts)));
  return findings;
}

function checkSlide(slide: Slide, i: number, kit: BrandKit, opts: { requireLogo?: boolean }): Finding[] {
  const f: Finding[] = [];
  const margin = kit.safeMargin ?? 48;

  for (const layer of slide.layers) {
    if (layer.x < 0 || layer.y < 0 || layer.x + layer.w > slide.width || layer.y + layer.h > slide.height) {
      if (!(layer.type === "shape" || (layer.type === "image" && layer.role === "background"))) {
        f.push({ slide: i, layer: layer.id, code: "OUT_OF_CANVAS", severity: "error", message: "Layer extends past the canvas" });
      }
    }
    if (layer.type !== "text") continue;

    const fit = fitText(layer, kit);
    if (!fit.fits) f.push({ slide: i, layer: layer.id, code: "TEXT_OVERFLOW", severity: "error",
      message: `Text does not fit its box even at ${fit.size}px` });
    if (fit.size < MIN_FONT_PX) f.push({ slide: i, layer: layer.id, code: "TEXT_TOO_SMALL", severity: "warning",
      message: `${fit.size}px is hard to read on a phone` });
    if (layer.x < margin || layer.y < margin || layer.x + layer.w > slide.width - margin || layer.y + layer.h > slide.height - margin) {
      f.push({ slide: i, layer: layer.id, code: "SAFE_MARGIN", severity: "warning", message: `Text within ${margin}px of the edge` });
    }

    const bg = backgroundBehind(layer, slide, kit);
    const ratio = contrast(resolveColor(layer.color, kit), bg);
    const need = fit.size >= 48 || (fit.size >= 37 && layer.weight >= 700) ? MIN_CONTRAST_LARGE : MIN_CONTRAST_BODY;
    if (ratio < need) f.push({ slide: i, layer: layer.id, code: "LOW_CONTRAST", severity: "error",
      message: `Contrast ${ratio.toFixed(2)}:1 is below ${need}:1` });
  }

  const photo = slide.layers.find((l) => l.type === "image" && (l.role === "photo" || l.role === "background"));
  if (photo && (photo.x > 0 || photo.y > 0 || photo.x + photo.w < slide.width)) {
    f.push({ slide: i, layer: photo.id, code: "EDGE_GAP", severity: "error", message: "Photo leaves an uncovered strip at the edge of the canvas" });
  }
  if (slide.layers.some((l) => l.type === "image" && l.role !== "logo" && !l.id.startsWith("grain") && !l.assetId)) {
    f.push({ slide: i, code: "PHOTO_NOT_IN_LIBRARY", severity: "error", message: "Photos must come from the licensed asset library (no assetId)" });
  }
  const isCover = slide.layers.some((l) => l.id === "hook");
  if (opts.requireLogo && !isCover && !slide.layers.some((l) => l.type === "image" && l.role === "logo")
      && !slide.layers.some((l) => l.id.startsWith("logo"))) {
    f.push({ slide: i, code: "NO_LOGO", severity: "warning", message: "No logo layer on this slide" });
  }
  if (slide.layers.some((l) => l.type === "image" && l.aiGenerated)) {
    f.push({ slide: i, code: "AI_IMAGERY", severity: "warning", message: "Contains AI-generated imagery: disclosure required" });
  }
  return f;
}

/** Topmost opaque shape under the text's center, else the slide background. */
function backgroundBehind(t: TextLayer, slide: Slide, kit: BrandKit): string {
  const cx = t.x + t.w / 2, cy = t.y + t.h / 2;
  const idx = slide.layers.indexOf(t);
  for (let j = idx - 1; j >= 0; j--) {
    const l = slide.layers[j];
    const inside = cx >= l.x && cx <= l.x + l.w && cy >= l.y && cy <= l.y + l.h;
    if (!inside) continue;
    if (l.type === "shape" && l.opacity >= 0.85) return resolveColor(l.fill, kit);
    if (l.type === "fade") {
      // judge at the text's TOP edge, where the fade is weakest
      const t = Math.max(0, Math.min(1, (t0(l, tLayerTop(slide, idx)))));
      const o = l.fromOpacity + (l.toOpacity - l.fromOpacity) * t;
      if (o >= 0.85) return resolveColor(l.color, kit);
      // see-through fade: judge against what is under it (a flat tile stays a flat tile)
      const under = slide.layers.slice(0, j).reverse().find((u) => cx >= u.x && cx <= u.x + u.w && cy >= u.y && cy <= u.y + u.h);
      if (under?.type === "shape" && under.opacity >= 0.85) return resolveColor(under.fill, kit);
      return "#7F7F7F"; // photo showing through: assume a mid-tone, forcing high-contrast text
    }
    if (l.type === "image" && l.role !== "logo") return "#7F7F7F";
  }
  const b = slide.background;
  if (b.type === "solid") return resolveColor(b.color, kit);
  // gradient: judge against the worse of its two ends
  const tc = resolveColor(t.color, kit);
  const [a, c] = [resolveColor(b.from, kit), resolveColor(b.to, kit)];
  return contrast(tc, a) < contrast(tc, c) ? a : c;
}

const t0 = (l: { y: number; h: number }, y: number) => (y - l.y) / l.h;
const tLayerTop = (slide: Slide, idx: number) => slide.layers[idx].y;

export function contrast(a: string, b: string): number {
  const L = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [L(a), L(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

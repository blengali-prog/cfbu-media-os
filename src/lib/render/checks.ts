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

  if (opts.requireLogo && !slide.layers.some((l) => l.type === "image" && l.role === "logo")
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
    if (l.type === "shape" && l.opacity >= 0.85 && cx >= l.x && cx <= l.x + l.w && cy >= l.y && cy <= l.y + l.h) {
      return resolveColor(l.fill, kit);
    }
  }
  const b = slide.background;
  if (b.type === "solid") return resolveColor(b.color, kit);
  // gradient: judge against the worse of its two ends
  const tc = resolveColor(t.color, kit);
  const [a, c] = [resolveColor(b.from, kit), resolveColor(b.to, kit)];
  return contrast(tc, a) < contrast(tc, c) ? a : c;
}

export function contrast(a: string, b: string): number {
  const L = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [L(a), L(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

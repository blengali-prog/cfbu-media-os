import type { BrandKit, TextLayer } from "./scene";

/**
 * Deterministic text fitting. Uses a per-font average glyph width (em fraction) to wrap
 * words and shrink the size until the text fits the box, never below minSize.
 * Conservative by design: QA re-checks the result.
 */
export interface FitResult {
  size: number;
  lines: string[];
  fits: boolean;
}

const DEFAULT_WIDTH_FACTOR = 0.56;

export function fitText(layer: TextLayer, kit: BrandKit): FitResult {
  const factor = kit.fonts.find((f) => f.name === layer.font)?.widthFactor ?? DEFAULT_WIDTH_FACTOR;
  const text = layer.uppercase ? layer.text.toUpperCase() : layer.text;
  const floor = layer.minSize ?? layer.size;
  for (let size = layer.size; size >= floor; size -= 2) {
    const lines = wrap(text, layer.w, size, factor, layer.letterSpacing);
    const tall = lines.length * size * layer.lineHeight;
    const tooMany = layer.maxLines !== undefined && lines.length > layer.maxLines;
    const tooWide = lines.some((l) => measure(l, size, factor, layer.letterSpacing) > layer.w);
    if (!tooMany && !tooWide && tall <= layer.h) return { size, lines, fits: true };
  }
  return { size: floor, lines: wrap(text, layer.w, floor, factor, layer.letterSpacing), fits: false };
}

function measure(s: string, size: number, factor: number, spacing: number) {
  return s.length * size * factor + Math.max(0, s.length - 1) * spacing;
}

function wrap(text: string, width: number, size: number, factor: number, spacing: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const trial = line ? `${line} ${word}` : word;
      if (measure(trial, size, factor, spacing) <= width || !line) line = trial;
      else { out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}

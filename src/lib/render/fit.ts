import opentype from "opentype.js";
import type { BrandKit, TextLayer } from "./scene";

/**
 * Deterministic text fitting using the real font metrics (opentype.js), the same glyph
 * advances Satori uses to draw. Wraps words, then shrinks the size until the text fits
 * its box and line limit, never below minSize. Falls back to an average-width estimate
 * only if a font file cannot be parsed.
 */
export interface FitResult {
  size: number;
  lines: string[];
  fits: boolean;
}

const fontCache = new WeakMap<object, opentype.Font | null>();

function pickFont(kit: BrandKit, name: string, weight: number) {
  const same = kit.fonts.filter((f) => f.name === name);
  if (!same.length) return undefined;
  return same.reduce((a, b) => (Math.abs(b.weight - weight) < Math.abs(a.weight - weight) ? b : a));
}

function parse(data: ArrayBuffer | Uint8Array): opentype.Font | null {
  if (fontCache.has(data)) return fontCache.get(data)!;
  let f: opentype.Font | null = null;
  try {
    const ab = data instanceof Uint8Array ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data;
    f = opentype.parse(ab as ArrayBuffer);
  } catch { f = null; }
  fontCache.set(data, f);
  return f;
}

export function measurer(layer: TextLayer, kit: BrandKit) {
  const entry = pickFont(kit, layer.font, layer.weight);
  const font = entry ? parse(entry.data) : null;
  const factor = entry?.widthFactor ?? 0.56;
  return (s: string, size: number) => {
    const base = font ? font.getAdvanceWidth(s, size, { kerning: true }) : s.length * size * factor;
    return base + Math.max(0, s.length - 1) * layer.letterSpacing;
  };
}

export function fitText(layer: TextLayer, kit: BrandKit): FitResult {
  const measure = measurer(layer, kit);
  const text = layer.uppercase ? layer.text.toUpperCase() : layer.text;
  const floor = layer.minSize ?? layer.size;
  for (let size = layer.size; size >= floor; size -= 1) {
    const lines = wrap(text, layer.w, size, measure);
    const tall = lines.length * size * layer.lineHeight;
    const tooMany = layer.maxLines !== undefined && lines.length > layer.maxLines;
    const tooWide = lines.some((l) => measure(l, size) > layer.w);
    if (!tooMany && !tooWide && tall <= layer.h) return { size, lines, fits: true };
  }
  return { size: floor, lines: wrap(text, layer.w, floor, measure), fits: false };
}

function wrap(text: string, width: number, size: number, measure: (s: string, size: number) => number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const trial = line ? `${line} ${word}` : word;
      if (measure(trial, size) <= width || !line) line = trial;
      else { out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}

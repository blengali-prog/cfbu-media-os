import opentype from "opentype.js";
import type { BrandKit, TextLayer } from "./scene";

/**
 * Deterministic text fitting using the real font metrics (opentype.js), the same glyph
 * advances Satori uses to draw. Wraps words, then shrinks the size until the text fits
 * its box and line limit, never below minSize. Falls back to an average-width estimate
 * only if a font file cannot be parsed.
 */
export interface Run { text: string; hl: boolean }
export interface FitResult {
  size: number;
  lines: string[];
  /** Each line split into runs; hl = inside a [[highlight]] marker. */
  runs: Run[][];
  fits: boolean;
}

interface Word { text: string; hl: boolean; br?: boolean }

/** "A [[B C]] D" -> words with highlight flags; markers never reach the canvas or the measurer. */
export function parseMarkup(text: string): Word[] {
  const out: Word[] = [];
  let hl = false;
  text.split("\n").forEach((para, p) => {
    if (p > 0) out.push({ text: "", hl: false, br: true });
    for (const raw of para.split(/\s+/).filter(Boolean)) {
      let w = raw;
      if (w.startsWith("[[")) { hl = true; w = w.slice(2); }
      const closes = w.includes("]]");
      w = w.replace("]]", "");
      if (w) out.push({ text: w, hl });
      if (closes) hl = false;
    }
  });
  return out;
}

export const stripMarkup = (t: string) => t.replace(/\[\[|\]\]/g, "");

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
  const words = parseMarkup(layer.uppercase ? layer.text.toUpperCase() : layer.text);
  const floor = layer.minSize ?? layer.size;
  const result = (size: number, wl: Word[][], fits: boolean): FitResult => ({
    size, fits, lines: wl.map((l) => l.map((w) => w.text).join(" ")), runs: wl.map(toRuns),
  });
  for (let size = layer.size; size >= floor; size -= 1) {
    const wl = wrap(words, layer.w, size, measure);
    const lines = wl.map((l) => l.map((w) => w.text).join(" "));
    const tall = lines.length * size * layer.lineHeight;
    const tooMany = layer.maxLines !== undefined && lines.length > layer.maxLines;
    const tooWide = lines.some((l) => measure(l, size) > layer.w);
    if (!tooMany && !tooWide && tall <= layer.h) return result(size, wl, true);
  }
  return result(floor, wrap(words, layer.w, floor, measure), false);
}

function toRuns(line: Word[]): Run[] {
  const runs: Run[] = [];
  for (const w of line) {
    const last = runs[runs.length - 1];
    if (last && last.hl === w.hl) last.text += " " + w.text;
    else runs.push({ text: w.text, hl: w.hl });
  }
  return runs;
}

function wrap(words: Word[], width: number, size: number, measure: (s: string, size: number) => number): Word[][] {
  const out: Word[][] = [];
  let line: Word[] = [];
  const str = (l: Word[]) => l.map((w) => w.text).join(" ");
  for (const w of words) {
    if (w.br) { out.push(line); line = []; continue; }
    if (!line.length || measure(str([...line, w]), size) <= width) line.push(w);
    else { out.push(line); line = [w]; }
  }
  out.push(line);
  return out;
}

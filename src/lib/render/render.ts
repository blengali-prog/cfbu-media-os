import satori from "satori";
import { renderAsync } from "@resvg/resvg-js";
import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import { mapLimit } from "../parallel";
import { fitText, measurer, type Run } from "./fit";
import { resolveColor, Scene, type BrandKit, type Layer, type Slide } from "./scene";

/**
 * Scene -> SVG (Satori) -> PNG (resvg). Pure and repeatable: the same scene and brand kit
 * always produce the same bytes, so a rendered file's hash can be approved.
 */

type El = { type: string; props: Record<string, unknown> };
const el = (type: string, style: Record<string, unknown>, children?: unknown, extra: Record<string, unknown> = {}): El =>
  ({ type, props: { style, children, ...extra } });

function layerToElement(layer: Layer, kit: BrandKit): El {
  const pos = { position: "absolute", left: layer.x, top: layer.y, width: layer.w, height: layer.h, display: "flex" };
  switch (layer.type) {
    case "shape":
      return el("div", { ...pos, backgroundColor: resolveColor(layer.fill, kit), opacity: layer.opacity, borderRadius: layer.radius });
    case "image":
      return el("img", {
        ...pos, objectFit: layer.fit, opacity: layer.opacity, borderRadius: layer.radius ?? 0,
        objectPosition: `${Math.round(layer.focusX * 100)}% ${Math.round(layer.focusY * 100)}%`,
      }, undefined, { src: layer.src, width: layer.w, height: layer.h });
    case "fade": {
      const hex = resolveColor(layer.color, kit);
      const rgba = (o: number) => `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${o})`;
      const angle = { down: 180, up: 0, right: 90, left: 270 }[layer.direction ?? "down"];
      return el("div", { ...pos, borderRadius: layer.radius ?? 0, backgroundImage: `linear-gradient(${angle}deg, ${rgba(layer.fromOpacity)}, ${rgba(layer.toOpacity)})` });
    }
    case "text": {
      const fit = fitText(layer, kit);
      const justify = { left: "flex-start", center: "center", right: "flex-end" }[layer.align];
      const hl = layer.highlightColor ? resolveColor(layer.highlightColor, kit) : resolveColor(layer.color, kit);
      // Highlighted lines are laid out word by word so each word keeps its own color.
      const space = measurer(layer, kit)(" ", fit.size) + layer.letterSpacing;
      const line = (runs: Run[], i: number) => !runs.length
        ? el("div", { display: "flex", height: fit.size * layer.lineHeight }, "", { key: String(i) })
        : runs.length <= 1 && !runs[0]?.hl
        ? el("div", { display: "flex", textAlign: layer.align }, runs[0]?.text ?? "", { key: String(i) })
        : el("div", { display: "flex", flexDirection: "row" }, runs.flatMap((r) => r.text.split(" ").map((w) => ({ w, hl: r.hl })))
            .map((x, j) => el("div", { display: "flex", marginLeft: j ? space : 0, ...(x.hl ? { color: hl } : {}) }, x.w, { key: String(j) })), { key: String(i) });
      return el("div", {
        ...pos, flexDirection: "column", justifyContent: layer.valign === "top" ? "flex-start" : layer.valign === "bottom" ? "flex-end" : "center",
        alignItems: justify, color: resolveColor(layer.color, kit),
        fontFamily: layer.font, fontWeight: layer.weight, fontSize: fit.size,
        lineHeight: layer.lineHeight, letterSpacing: layer.letterSpacing,
      }, fit.runs.map(line));
    }
  }
}

function slideToElement(slide: Slide, kit: BrandKit): El {
  const bg = slide.background.type === "solid"
    ? { backgroundColor: resolveColor(slide.background.color, kit) }
    : { backgroundImage: `linear-gradient(${slide.background.angle}deg, ${resolveColor(slide.background.from, kit)}, ${resolveColor(slide.background.to, kit)})` };
  return el("div", { width: slide.width, height: slide.height, display: "flex", position: "relative", ...bg },
    slide.layers.map((l) => layerToElement(l, kit)));
}

export interface RenderedSlide {
  png: Uint8Array;
  sha256: string;
  width: number;
  height: number;
}

export async function renderSlide(slide: Slide, kit: BrandKit): Promise<RenderedSlide> {
  const svg = await satori(slideToElement(slide, kit) as any, {
    width: slide.width,
    height: slide.height,
    fonts: kit.fonts.map((f) => ({ name: f.name, data: f.data as ArrayBuffer, weight: f.weight as any, style: "normal" as const })),
  });
  // Rasterizing is most of the work; renderAsync runs it off the main thread, so slides can overlap.
  const png = (await renderAsync(svg, { fitTo: { mode: "original" }, font: { loadSystemFonts: false } })).asPng();
  return { png, sha256: createHash("sha256").update(png).digest("hex"), width: slide.width, height: slide.height };
}

export async function renderScene(scene: Scene, kit: BrandKit): Promise<RenderedSlide[]> {
  const parsed = Scene.parse(scene);
  // Bounded: each slide in flight holds its photo as base64 plus a decoded copy. Node's pool has 4 threads.
  return mapLimit(parsed.slides, Math.min(4, availableParallelism()), (s) => renderSlide(s, kit));
}

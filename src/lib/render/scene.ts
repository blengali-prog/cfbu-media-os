import { z } from "zod";

/**
 * Editable scene graph. Every graphic is data: a canvas plus ordered layers.
 * "Make the logo smaller" edits one layer and re-renders; nothing else changes.
 * Colors may be hex or brand tokens ("token:accent") resolved from the brand palette.
 */

const Color = z.string().regex(/^(#[0-9a-fA-F]{6}|token:[a-z0-9_-]+)$/, "hex like #112233 or token:name");
const Box = { x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() };

export const TextLayer = z.object({
  id: z.string(),
  type: z.literal("text"),
  ...Box,
  text: z.string().min(1),
  font: z.string(),                         // family name registered for the brand
  weight: z.number().int().min(100).max(900).default(700),
  size: z.number().positive(),
  minSize: z.number().positive().optional(), // auto-shrink floor; overflow below this fails QA
  color: Color,
  align: z.enum(["left", "center", "right"]).default("left"),
  valign: z.enum(["top", "middle", "bottom"]).optional(),
  lineHeight: z.number().positive().default(1.05),
  maxLines: z.number().int().positive().optional(),
  uppercase: z.boolean().default(false),
  letterSpacing: z.number().default(0),
  role: z.enum(["headline", "subhead", "body", "stat", "label", "cta", "credit"]).default("body"),
  /** Color for phrases marked [[like this]] in the text (the brand's lime keyword highlight). */
  highlightColor: Color.optional(),
});

export const ShapeLayer = z.object({
  id: z.string(),
  type: z.literal("shape"),
  ...Box,
  fill: Color,
  opacity: z.number().min(0).max(1).default(1),
  radius: z.number().min(0).default(0),
});

export const ImageLayer = z.object({
  id: z.string(),
  type: z.literal("image"),
  ...Box,
  src: z.string(),                          // data: URI at render time; asset path in storage
  fit: z.enum(["cover", "contain"]).default("cover"),
  role: z.enum(["photo", "logo", "illustration", "background"]).default("photo"),
  assetId: z.string().optional(),
  aiGenerated: z.boolean().default(false),
  opacity: z.number().min(0).max(1).default(1),
  radius: z.number().min(0).optional(),     // rounded corners; w/2 makes a circle (avatars)
  /** Focal point for cover crops, 0..1 (0.5,0.3 keeps faces/helmets in frame). */
  focusX: z.number().min(0).max(1).default(0.5),
  focusY: z.number().min(0).max(1).default(0.35),
});

/** Vertical fade, e.g. photo dissolving into the dark text panel. */
export const FadeLayer = z.object({
  id: z.string(),
  type: z.literal("fade"),
  ...Box,
  color: Color,
  fromOpacity: z.number().min(0).max(1).default(0),
  toOpacity: z.number().min(0).max(1).default(1),
  /** Which way the fade runs, from fromOpacity to toOpacity. Default "down". */
  direction: z.enum(["down", "up", "right", "left"]).optional(),
  radius: z.number().min(0).optional(),
});

export const Layer = z.discriminatedUnion("type", [TextLayer, ShapeLayer, ImageLayer, FadeLayer]);

export const Background = z.discriminatedUnion("type", [
  z.object({ type: z.literal("solid"), color: Color }),
  z.object({ type: z.literal("gradient"), from: Color, to: Color, angle: z.number().default(180) }),
]);

export const Slide = z.object({
  width: z.number().int().positive().default(1080),
  height: z.number().int().positive().default(1440),
  background: Background,
  layers: z.array(Layer),
});

export const Scene = z.object({ slides: z.array(Slide).min(1).max(20) });

export type TextLayer = z.infer<typeof TextLayer>;
export type ShapeLayer = z.infer<typeof ShapeLayer>;
export type ImageLayer = z.infer<typeof ImageLayer>;
export type FadeLayer = z.infer<typeof FadeLayer>;
export type Layer = z.infer<typeof Layer>;
export type Slide = z.infer<typeof Slide>;
export type Scene = z.infer<typeof Scene>;

export interface BrandKit {
  palette: Record<string, string>;          // token -> hex
  fonts: Array<{ name: string; weight: number; data: ArrayBuffer | Uint8Array; widthFactor?: number }>;
  safeMargin?: number;                      // px kept clear on every edge
}

export function resolveColor(c: string, kit: BrandKit): string {
  if (!c.startsWith("token:")) return c;
  const hex = kit.palette[c.slice(6)];
  if (!hex) throw new Error(`Unknown color token ${c}`);
  return hex;
}

/** Apply a targeted edit to one layer and return a NEW scene (versions are immutable). */
export function editLayer(scene: Scene, slideIndex: number, layerId: string, patch: Partial<Layer>): Scene {
  const next: Scene = structuredClone(scene);
  const slide = next.slides[slideIndex];
  if (!slide) throw new Error(`No slide ${slideIndex}`);
  const i = slide.layers.findIndex((l) => l.id === layerId);
  if (i < 0) throw new Error(`No layer ${layerId} on slide ${slideIndex}`);
  slide.layers[i] = Layer.parse({ ...slide.layers[i], ...patch, id: layerId, type: slide.layers[i].type });
  return next;
}

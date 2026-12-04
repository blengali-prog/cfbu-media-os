import sharp from "sharp";
import type { AssetCandidate, MediaRequest, VisualVerification } from "../../src/lib/media/types";

/** Synthetic photos: structured shapes so perceptual hashes behave like real images. */
export async function scene(w: number, h: number, seed = 1, format: "jpeg" | "png" = "jpeg"): Promise<Buffer> {
  // mulberry32: independent pseudo-random layouts per seed
  let t = (seed * 0x9e3779b9) >>> 0;
  const rnd = () => { t = (t + 0x6d2b79f5) >>> 0; let x = Math.imul(t ^ (t >>> 15), 1 | t); x ^= x + Math.imul(x ^ (x >>> 7), 61 | x); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const rects = Array.from({ length: 18 }, () =>
    `<rect x="${Math.round(rnd() * w)}" y="${Math.round(rnd() * h)}" width="${Math.round(60 + rnd() * w / 3)}" height="${Math.round(60 + rnd() * h / 3)}" fill="hsl(${Math.round(rnd() * 360)},70%,${Math.round(5 + rnd() * 90)}%)"/>`).join("");
  const circles = Array.from({ length: 14 }, () =>
    `<circle cx="${Math.round(rnd() * w)}" cy="${Math.round(rnd() * h)}" r="${Math.round(30 + rnd() * w / 7)}" fill="hsl(${Math.round(rnd() * 360)},70%,${Math.round(5 + rnd() * 90)}%)"/>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="hsl(${Math.round(rnd() * 360)},40%,${Math.round(20 + rnd() * 60)}%)"/>${rects}${circles}</svg>`;
  const img = sharp(Buffer.from(svg));
  return format === "jpeg" ? img.jpeg({ quality: 88 }).toBuffer() : img.png().toBuffer();
}

export const licensed = { status: "licensed" as const, source: "Imagn Images", reference: "imagn:30416610", attribution: "Butch Dill-Imagn Images" };

export function candidate(over: Partial<AssetCandidate> = {}): AssetCandidate {
  return { id: "imagn:1", provider: "imagn", players: [{ name: "Gio Lopez", teamSlug: "wake-forest" }], teamSlug: "wake-forest", license: licensed, ...over };
}

export function request(over: Partial<MediaRequest> = {}): MediaRequest {
  return { brandId: "b1", league: "ncaaf", story: "Wake Forest plays Miami for the ACC title", players: [{ name: "Gio Lopez", teamSlug: "wake-forest" }], teamSlug: "wake-forest", role: "slide", ...over };
}

export function verified(over: Partial<VisualVerification> = {}): VisualVerification {
  return {
    model: "test", playerIdentity: { match: "yes", confidence: 0.97 }, teamUniform: { match: "yes", confidence: 0.96 },
    watermark: { present: false, confidence: 0.9 }, sharpness: 0.95, storyRelevance: 0.95, composition: 0.95, lighting: 0.95,
    facesVisible: true, ...over,
  };
}

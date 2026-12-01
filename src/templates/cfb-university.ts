import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { BrandKit, Scene } from "../lib/render/scene";

/**
 * Starter brand kit and a two-slide demo carousel for CFB University.
 * PLACEHOLDERS until Phase 2: palette is approximated from the silver + lime wordmark,
 * fonts are open-licensed (SIL OFL) stand-ins, and the wordmark is drawn as text.
 * Replace with the real logo files, fonts and Brand DNA from your references.
 * The demo copy makes no factual claims.
 */

const require = createRequire(import.meta.url);
const font = (pkg: string, file: string) => readFileSync(require.resolve(`${pkg}/files/${file}`));

export function cfbUniversityKit(): BrandKit {
  return {
    palette: {
      ink: "#0A0D12",
      panel: "#141A22",
      silver: "#C9CED6",
      lime: "#C6F432",
      white: "#F4F6F8",
      muted: "#8A93A0",
    },
    fonts: [
      { name: "Oswald", weight: 700, data: font("@fontsource/oswald", "oswald-latin-700-normal.woff"), widthFactor: 0.47 },
      { name: "Oswald", weight: 500, data: font("@fontsource/oswald", "oswald-latin-500-normal.woff"), widthFactor: 0.45 },
      { name: "Inter", weight: 600, data: font("@fontsource/inter", "inter-latin-600-normal.woff"), widthFactor: 0.52 },
      { name: "Inter", weight: 400, data: font("@fontsource/inter", "inter-latin-400-normal.woff"), widthFactor: 0.5 },
    ],
    safeMargin: 64,
  };
}

const wordmark = (y: number) => [
  { id: "logo-college", type: "text" as const, x: 330, y, w: 200, h: 56, text: "COLLEGE", font: "Oswald", weight: 700,
    size: 40, color: "token:silver", align: "right" as const, lineHeight: 1, uppercase: true, letterSpacing: 2, role: "label" as const },
  { id: "logo-football", type: "text" as const, x: 540, y, w: 240, h: 56, text: "FOOTBALL", font: "Oswald", weight: 700,
    size: 40, color: "token:lime", align: "left" as const, lineHeight: 1, uppercase: true, letterSpacing: 2, role: "label" as const },
];

export const demoCarousel: Scene = {
  slides: [
    {
      width: 1080, height: 1350,
      background: { type: "gradient", from: "token:panel", to: "token:ink", angle: 180 },
      layers: [
        { id: "accent-bar", type: "shape", x: 80, y: 120, w: 12, h: 560, fill: "token:lime", opacity: 1, radius: 6 },
        { id: "label-bg", type: "shape", x: 120, y: 120, w: 220, h: 64, fill: "token:lime", opacity: 1, radius: 8 },
        { id: "label", type: "text", x: 120, y: 120, w: 220, h: 64, text: "DEBATE", font: "Oswald", weight: 700, size: 36,
          color: "token:ink", align: "center", lineHeight: 1, uppercase: true, letterSpacing: 3, role: "label" },
        { id: "headline", type: "text", x: 120, y: 220, w: 860, h: 460, text: "What's the best rivalry week ever?",
          font: "Oswald", weight: 700, size: 132, minSize: 84, color: "token:white", align: "left", lineHeight: 1.02,
          maxLines: 4, uppercase: true, letterSpacing: 0, role: "headline" },
        { id: "subhead", type: "text", x: 120, y: 730, w: 860, h: 120, text: "Swipe for the rules, then make your case in the comments.",
          font: "Inter", weight: 400, size: 40, minSize: 32, color: "token:silver", align: "left", lineHeight: 1.25,
          maxLines: 3, uppercase: false, letterSpacing: 0, role: "subhead" },
        { id: "rule", type: "shape", x: 120, y: 1160, w: 840, h: 2, fill: "token:muted", opacity: 1, radius: 0 },
        ...wordmark(1190),
      ],
    },
    {
      width: 1080, height: 1350,
      background: { type: "solid", color: "token:ink" },
      layers: [
        { id: "title", type: "text", x: 120, y: 140, w: 860, h: 150, text: "The rules", font: "Oswald", weight: 700, size: 110,
          color: "token:lime", align: "left", lineHeight: 1, uppercase: true, letterSpacing: 0, role: "headline" },
        { id: "card-1", type: "shape", x: 120, y: 340, w: 840, h: 200, fill: "token:panel", opacity: 1, radius: 16 },
        { id: "card-1-n", type: "text", x: 150, y: 370, w: 100, h: 140, text: "1", font: "Oswald", weight: 700, size: 96,
          color: "token:lime", align: "center", lineHeight: 1, uppercase: false, letterSpacing: 0, role: "stat" },
        { id: "card-1-t", type: "text", x: 280, y: 370, w: 640, h: 140, text: "Pick one rivalry weekend from any season.",
          font: "Inter", weight: 600, size: 44, minSize: 34, color: "token:white", align: "left", lineHeight: 1.2,
          maxLines: 3, uppercase: false, letterSpacing: 0, role: "body" },
        { id: "card-2", type: "shape", x: 120, y: 570, w: 840, h: 200, fill: "token:panel", opacity: 1, radius: 16 },
        { id: "card-2-n", type: "text", x: 150, y: 600, w: 100, h: 140, text: "2", font: "Oswald", weight: 700, size: 96,
          color: "token:lime", align: "center", lineHeight: 1, uppercase: false, letterSpacing: 0, role: "stat" },
        { id: "card-2-t", type: "text", x: 280, y: 600, w: 640, h: 140, text: "Defend it in one sentence.",
          font: "Inter", weight: 600, size: 44, minSize: 34, color: "token:white", align: "left", lineHeight: 1.2,
          maxLines: 3, uppercase: false, letterSpacing: 0, role: "body" },
        { id: "card-3", type: "shape", x: 120, y: 800, w: 840, h: 200, fill: "token:panel", opacity: 1, radius: 16 },
        { id: "card-3-n", type: "text", x: 150, y: 830, w: 100, h: 140, text: "3", font: "Oswald", weight: 700, size: 96,
          color: "token:lime", align: "center", lineHeight: 1, uppercase: false, letterSpacing: 0, role: "stat" },
        { id: "card-3-t", type: "text", x: 280, y: 830, w: 640, h: 140, text: "Best answer gets pinned.",
          font: "Inter", weight: 600, size: 44, minSize: 34, color: "token:white", align: "left", lineHeight: 1.2,
          maxLines: 3, uppercase: false, letterSpacing: 0, role: "body" },
        { id: "rule", type: "shape", x: 120, y: 1160, w: 840, h: 2, fill: "token:muted", opacity: 1, radius: 0 },
        ...wordmark(1190),
      ],
    },
  ],
};

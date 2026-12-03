import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Layer, Slide, TextLayer } from "../lib/render/scene";
import { cfbUniversityKit, smartQuotes, type Photo } from "./cfb-university";
import { team, type Team } from "../brands/cfb-university/teams";
import { contrast } from "../lib/render/checks";

/**
 * CFB University ranking graphics, the brand's weekly list posts. Both are single 1080x1440 images
 * on near-black with lime accents, measured from the published posts:
 *   - top25Grid:     "TOP 25 RANKINGS", 5x5 team-color tiles (rank, logo, name), week + handle footer
 *                    (DdRQqlQiM4q, DdjCeONqxT0, DeHDO3rCVWJ, DgXTt5SB2O2)
 *   - watchList:     "HEISMAN WATCH"-style top 10: lime rank chips, team-color bars with name and
 *                    "TEAM · POS", a featured player photo on the right, FEATURED tag
 *                    (DfpbOcYiBVj, DgNl6zJB5TU)
 * Uses the house kit: Anton for all text, Norwester for the handle.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const png = (path: string) => `data:image/png;base64,${readFileSync(join(root, path)).toString("base64")}`;
const teamLogo = (t: Team) => {
  const p = `assets/teams/${t.slug}.png`;
  return existsSync(join(root, p)) ? png(p) : null;
};

export const RW = 1080, RH = 1440;
export const rankingsKit = () => {
  const kit = cfbUniversityKit();
  kit.palette = { ...kit.palette, ink: "#121212", chip: "#0B0B0B", dim: "#BDBDBD", white: "#FFFFFF" };
  return kit;
};

const txt = (id: string, t: string, x: number, y: number, w: number, h: number, o: Partial<TextLayer> = {}): Layer => ({
  id, type: "text", x, y, w, h, text: smartQuotes(t), font: "Anton", weight: 400, size: 40, color: "token:text", align: "center",
  valign: "middle", lineHeight: 1, uppercase: true, letterSpacing: 0, role: "label", maxLines: 1, ...o,
});
const box = (id: string, x: number, y: number, w: number, h: number, fill: string, radius = 0, opacity = 1): Layer =>
  ({ id, type: "shape", x, y, w, h, fill, opacity, radius });
const wordmark = (x: number, y: number, w: number, opacity = 1, id = "logo"): Layer => ({
  id, type: "image", x, y, w, h: Math.round(w / 1.758), fit: "contain", role: "logo",
  src: png("assets/brands/cfb-university/logo.png"), aiGenerated: false, opacity, focusX: 0.5, focusY: 0.5,
});

/** Placeholder mark color on the white plate: the team color when it reads on white, else its darker color. */
const markColor = (t: Team) => [t.primary, t.secondary, "#121212"].find((c) => contrast(c, "#FFFFFF") >= 4.5)!;

/** Team mark inside a white plate: the licensed logo file when present, else the short mark in team color. */
function plate(id: string, t: Team, x: number, y: number, w: number, h: number, radius: number): Layer[] {
  const logo = teamLogo(t);
  return [
    box(`${id}-plate`, x, y, w, h, "#FFFFFF", radius),
    logo
      ? { id: `${id}-logo`, type: "image", x: x + w * 0.14, y: y + h * 0.14, w: w * 0.72, h: h * 0.72, fit: "contain", role: "logo",
          src: logo, aiGenerated: false, opacity: 1, focusX: 0.5, focusY: 0.5 }
      : txt(`${id}-mark`, t.mark, x + 6, y + 4, w - 12, h - 8, { size: Math.round(h * 0.5), minSize: 16, color: markColor(t) }),
  ];
}

/** Light team colors (Missouri gold, Carolina blue) take dark labels so they stay readable. */
const onColor = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? "#121212" : "#FFFFFF";
};

export interface Top25Options { teams: string[]; label: string; kicker?: string; title?: string }

/** TOP 25 RANKINGS grid. `teams` are slugs in rank order (25). `label` is the footer, e.g. "WEEK 3". */
export function top25Grid(o: Top25Options): Slide {
  if (o.teams.length !== 25) throw new Error(`Top 25 grid needs 25 teams, got ${o.teams.length}`);
  const L = 57, R = 1023, TILE = 180, GAP = 16, TOP = 300;
  const layers: Layer[] = [
    wordmark(44, 56, 66),
    txt("kicker", o.kicker ?? "COLLEGE FOOTBALL", 140, 54, 800, 52, { size: 40, letterSpacing: 13, color: "token:lime" }),
    txt("title", o.title ?? "TOP 25 RANKINGS", 90, 118, 900, 140, { size: 150, minSize: 90, letterSpacing: 0, role: "headline" }),
    box("rule-top", L, 266, R - L, 3, "token:lime"),
  ];
  o.teams.forEach((slug, i) => {
    const t = team(slug), col = i % 5, row = Math.floor(i / 5);
    const x = L + col * (TILE + GAP), y = TOP + row * (TILE + GAP), id = `t${i + 1}`;
    layers.push(
      box(`${id}-tile`, x, y, TILE, TILE, t.primary, 6),
      { id: `${id}-shade`, type: "fade", x, y, w: TILE, h: TILE, color: "#000000", fromOpacity: 0, toOpacity: 0.28, radius: 6 },
      ...plate(id, t, x + 29, y + 24, TILE - 58, 106, 12),
      txt(`${id}-rank`, String(i + 1), x + 8, y + 6, 40, 26, { size: 22, align: "left", color: onColor(t.primary) }),
      txt(`${id}-name`, t.name, x + 6, y + 140, TILE - 12, 26, { size: 18, minSize: 12, letterSpacing: 0.8, color: onColor(t.primary) }),
    );
  });
  layers.push(
    box("rule-bottom", L, 1288, R - L, 3, "token:lime"),
    txt("label", o.label, L, 1318, 500, 60, { size: 44, align: "left", minSize: 28 }),
    wordmark(650, 1337, 46, 0.6, "logo-footer"),     // small, muted mark beside the handle
    txt("handle", "@COLLEGEFOOTBALL", 690, 1330, R - 690, 40, { font: "Norwester", size: 31, letterSpacing: 4, align: "right", role: "credit" }),
  );
  return { width: RW, height: RH, background: { type: "solid", color: "token:ink" }, layers };
}

export interface WatchRow { name: string; team: string; pos: string }
export interface WatchListOptions {
  title?: [string, string];   // two stacked lines, e.g. ["HEISMAN", "WATCH"]
  kicker: string;             // "2026 CFB RANKINGS"
  rows: WatchRow[];           // 10, in rank order
  featured: { photo: Photo; caption: string };   // cut-out or action photo; caption "#4 CJ CARR · QB"
}

/** Top-10 watch list with a featured player photo on the right. */
export function watchList(o: WatchListOptions): Slide {
  if (o.rows.length !== 10) throw new Error(`Watch list needs 10 rows, got ${o.rows.length}`);
  const [t1, t2] = o.title ?? ["HEISMAN", "WATCH"];
  const CHIP_X = 42, CHIP = 78, BAR_X = 127, BAR_W = 552, ROW_H = 84, PITCH = 94.5, TOP = 386;
  const layers: Layer[] = [
    { id: "photo", type: "image", x: 470, y: 0, w: RW - 470, h: RH, fit: "cover", role: "illustration", src: o.featured.photo.src,
      assetId: o.featured.photo.assetId, aiGenerated: false, opacity: 1, focusX: o.featured.photo.focusX ?? 0.5, focusY: o.featured.photo.focusY ?? 0.2 },
    { id: "photo-fade", type: "fade", x: 470, y: 0, w: 300, h: RH, color: "token:ink", fromOpacity: 1, toOpacity: 0, direction: "right" },
    txt("kicker", o.kicker, 110, 46, 500, 36, { size: 23, letterSpacing: 4, color: "token:lime" }),
    txt("title-1", t1, 90, 100, 540, 142, { size: 168, minSize: 80, role: "headline" }),
    txt("title-2", t2, 90, 240, 540, 124, { size: 134, minSize: 70, role: "headline" }),
  ];
  o.rows.forEach((r, i) => {
    const t = team(r.team), y = Math.round(TOP + i * PITCH), id = `r${i + 1}`;
    layers.push(
      box(`${id}-chip`, CHIP_X, y, CHIP, ROW_H, "token:lime", 2),
      txt(`${id}-num`, String(i + 1).padStart(2, "0"), CHIP_X, y + 4, CHIP, ROW_H - 8, { size: 40, color: "#121212" }),
      box(`${id}-bar`, BAR_X, y, BAR_W, ROW_H, t.primary, 2),
      // dark under the text, dissolving into the team color toward the logo disc
      box(`${id}-bar-dark`, BAR_X, y, 250, ROW_H, "#161616", 2),
      { id: `${id}-bar-fade`, type: "fade", x: BAR_X + 250, y, w: 260, h: ROW_H, color: "#161616", fromOpacity: 1, toOpacity: 0, direction: "right" },
      txt(`${id}-name`, r.name, BAR_X + 14, y + 10, 330, 38, { size: 32, minSize: 22, align: "left" }),
      txt(`${id}-sub`, `${t.name} · ${r.pos}`, BAR_X + 14, y + 52, 330, 22, { size: 17, minSize: 12, align: "left", letterSpacing: 1, color: "token:dim" }),
      box(`${id}-disc`, BAR_X + BAR_W - 66, y + 16, 52, 52, "#FFFFFF", 26),
      ...(teamLogo(t)
        ? [{ id: `${id}-logo`, type: "image" as const, x: BAR_X + BAR_W - 60, y: y + 22, w: 40, h: 40, fit: "contain" as const, role: "logo" as const,
            src: teamLogo(t)!, aiGenerated: false, opacity: 1, focusX: 0.5, focusY: 0.5 }]
        : [txt(`${id}-mark`, t.mark, BAR_X + BAR_W - 64, y + 26, 48, 32, { size: 18, minSize: 10, color: markColor(t) })]),
    );
  });
  layers.push(
    txt("handle", "@COLLEGEFOOTBALL", 110, 1368, 500, 34, { font: "Norwester", size: 22, letterSpacing: 6, role: "credit" }),
    box("featured-box", 770, 1352, 276, 50, "#0B0B0B", 2),
    box("featured-edge", 770, 1352, 276, 50, "token:lime", 2, 0.18),
    txt("featured", `FEATURED · ${o.featured.caption}`, 778, 1358, 260, 38, { size: 22, minSize: 14, color: "token:lime", letterSpacing: 0.5 }),
  );
  return { width: RW, height: RH, background: { type: "solid", color: "token:ink" }, layers };
}

import { mkdirSync, writeFileSync } from "node:fs";
import { renderScene } from "../src/lib/render/render";
import { checkScene } from "../src/lib/render/checks";
import { editLayer } from "../src/lib/render/scene";
import { cfbUniversityKit, demoCarousel } from "../src/templates/cfb-university";

const kit = cfbUniversityKit();
mkdirSync("out", { recursive: true });

const findings = checkScene(demoCarousel, kit, { requireLogo: true });
console.log("QA findings:", findings.length ? findings : "none");

const slides = await renderScene(demoCarousel, kit);
slides.forEach((s, i) => {
  writeFileSync(`out/demo-slide-${i + 1}.png`, s.png);
  console.log(`out/demo-slide-${i + 1}.png  ${s.width}x${s.height}  sha256 ${s.sha256.slice(0, 16)}…`);
});

// "Make the logo smaller": one layer-level edit, one re-render.
const smaller = editLayer(editLayer(demoCarousel, 0, "logo-college", { size: 30 } as any), 0, "logo-football", { size: 30 } as any);
const [edited] = await renderScene({ slides: [smaller.slides[0]] }, kit);
writeFileSync("out/demo-slide-1-smaller-logo.png", edited.png);
console.log(`out/demo-slide-1-smaller-logo.png  sha256 ${edited.sha256.slice(0, 16)}…`);

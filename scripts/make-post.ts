/**
 * Render drafts from post specs. Give it a whole day at once: starting up costs more than a slide.
 *   npx tsx scripts/make-post.ts drafts/2026-12-03/fsu-coach.json [more.json ...] [--out out]
 * Writes <out>/<id>/slide-N.png, caption.txt and review.md (sources, photo credits, warnings).
 * A draft that breaks a brand rule renders nothing; the others still render, and the exit code is 1.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { renderScene } from "../src/lib/render/render";
import { blocking, buildFromSpec } from "../src/pipeline/build";

const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const outRoot = outAt >= 0 ? args[outAt + 1] : "out";
const specPaths = args.filter((a, i) => !a.startsWith("--") && (outAt < 0 || i !== outAt + 1));
if (!specPaths.length || !outRoot) { console.error("usage: make-post.ts <spec.json> [more.json ...] [--out dir]"); process.exit(2); }

let ok = true;
for (const p of specPaths) {
  try { ok = (await makePost(p)) && ok; } catch (e: any) { console.error(`FAILED ${p}\n${e.message}`); ok = false; }
}
process.exitCode = ok ? 0 : 1;

async function makePost(specPath: string): Promise<boolean> {
  const raw = JSON.parse(readFileSync(specPath, "utf8"));
  let built;
  try {
    built = buildFromSpec(raw, dirname(resolve(specPath)));
  } catch (e: any) {
    console.error(`BLOCKED ${raw.id ?? specPath}\n${e.message}`);
    return false;
  }
  const stop = blocking(built).filter((x: any) => x.code !== "PHOTO_PENDING");
  const pending = built.issues.filter((x) => x.code === "PHOTO_PENDING");
  if (stop.length) {
    console.error(`BLOCKED ${built.spec.id}\n` + stop.map((x: any) => `- ${x.code}: ${x.message}`).join("\n"));
    return false;
  }

  const dir = join(outRoot, built.spec.id);
  mkdirSync(dir, { recursive: true });
  const slides = await renderScene(built.scene, built.kit);
  slides.forEach((s, i) => writeFileSync(join(dir, `slide-${i + 1}.png`), s.png));
  writeFileSync(join(dir, "caption.txt"), built.spec.caption.trim() + "\n");

  const warn = [...built.issues, ...built.qa].filter((x) => x.severity === "warning" && !["TEXT_TOO_SMALL", "NOT_UPPERCASE"].includes(x.code));
  const credits = Object.entries(built.spec.photos).map(([k, p]) => `- ${k}: ${p.credit} (${p.provider} #${p.imageId})${p.file ? "" : " (pending)"}`);
  writeFileSync(join(dir, "review.md"), [
    `# ${built.spec.id}${pending.length ? " (PREVIEW: waiting on photos, not approvable yet)" : ""}`, "", built.spec.story, "",
    ...(pending.length ? ["## Photos to drop in", ...pending.map((p) => `- ${p.message}`), ""] : []),
    `Format: ${built.spec.post.format}, ${slides.length} slide(s)`, "",
    "## Sources", ...built.spec.sources.map((s) => `- ${s.name}${s.url ? ` ${s.url}` : ""}`), "",
    "## Photo credits", ...(credits.length ? credits : ["- none (graphic only)"]), "",
    "## Check before approving", ...(warn.length ? warn.map((w: any) => `- ${w.message}`) : ["- nothing flagged"]), "",
    "## Caption", "", built.spec.caption.trim(), "",
  ].join("\n"));
  console.log(`${pending.length ? "PREVIEW" : "OK"} ${built.spec.id}: ${slides.length} slide(s) -> ${dir}${warn.length ? ` (${warn.length} to check)` : ""}`);
  return true;
}

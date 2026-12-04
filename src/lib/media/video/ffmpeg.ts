import { spawn } from "node:child_process";

/**
 * FFmpeg / rembg command builders and a guarded runner. Builders are pure (tested without
 * running anything); the runner uses spawn with an argument array (never a shell string),
 * a timeout, and an output size cap. Source files must already be authorized and local.
 */

export interface RunResult { code: number; stdout: string; stderr: string }

export function run(cmd: string, args: string[], timeoutMs = 120_000, maxOutput = 2_000_000): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const cap = (s: string, d: Buffer) => (s.length < maxOutput ? s + d.toString() : s);
    p.stdout.on("data", (d) => { stdout = cap(stdout, d); });
    p.stderr.on("data", (d) => { stderr = cap(stderr, d); });
    const t = setTimeout(() => { p.kill("SIGKILL"); reject(new Error(`${cmd} timed out after ${timeoutMs}ms`)); }, timeoutMs);
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code) => { clearTimeout(t); resolve({ code: code ?? -1, stdout, stderr }); });
  });
}

const sec = (n: number) => n.toFixed(3);

/** Scene changes as timestamps (seconds) via the select filter; parse with parseSceneTimes. */
export function sceneDetectArgs(input: string, threshold = 0.35): string[] {
  return ["-hide_banner", "-nostats", "-i", input, "-vf", `select='gt(scene,${threshold})',showinfo`, "-an", "-f", "null", "-"];
}
export function parseSceneTimes(stderr: string): number[] {
  return [...stderr.matchAll(/pts_time:([0-9.]+)/g)].map((m) => Number(m[1])).filter(Number.isFinite);
}

export interface ReframeOptions {
  start: number; end: number;
  srcWidth: number; srcHeight: number;
  /** Horizontal focus 0-1 (from player tracking); 0.5 = center. */
  focusX?: number;
  outWidth?: number; outHeight?: number;
  /** Refuse reframes that would enlarge the source more than this (soft footage). */
  maxUpscale?: number;
}

export class UpscaleError extends Error {}

/** Cut [start, end] and reframe 16:9 (or any) to 9:16 around focusX. */
export function reframe916Args(input: string, output: string, o: ReframeOptions): string[] {
  const outW = o.outWidth ?? 1080, outH = o.outHeight ?? 1920;
  const cropH = o.srcHeight;
  const cropW = Math.min(o.srcWidth, Math.round((cropH * outW) / outH / 2) * 2);
  const scale = outH / cropH;
  if (scale > (o.maxUpscale ?? 2)) throw new UpscaleError(`source ${o.srcWidth}x${o.srcHeight} would be enlarged ${scale.toFixed(2)}x for ${outW}x${outH}`);
  const fx = Math.max(0, Math.min(1, o.focusX ?? 0.5));
  const x = Math.round(Math.max(0, Math.min(o.srcWidth - cropW, fx * o.srcWidth - cropW / 2)));
  if (!(o.end > o.start)) throw new Error("end must be after start");
  return [
    "-hide_banner", "-y", "-ss", sec(o.start), "-to", sec(o.end), "-i", input,
    "-vf", `crop=${cropW}:${cropH}:${x}:0,scale=${outW}:${outH}:flags=lanczos,setsar=1`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", output,
  ];
}

export function probeArgs(input: string): string[] {
  return ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,duration", "-of", "json", input];
}

/** Cut-out (background removal) with the rembg CLI, installed on the video worker. */
export function rembgArgs(input: string, output: string, model = "u2net_human_seg"): string[] {
  return ["i", "-m", model, input, output];
}

/** Structured JSON logs (one line per event) for workers; never log secrets or raw external text. */

export type Level = "debug" | "info" | "warn" | "error";
export interface LogFields { [k: string]: unknown }

const SECRETISH = /(key|token|secret|password|authorization|cookie)/i;

export function redact(fields: LogFields): LogFields {
  const out: LogFields = {};
  for (const [k, v] of Object.entries(fields)) out[k] = SECRETISH.test(k) ? "[redacted]" : v;
  return out;
}

export function makeLogger(base: LogFields = {}, sink: (line: string) => void = (l) => process.stdout.write(l + "\n")) {
  const emit = (level: Level, msg: string, fields: LogFields = {}) =>
    sink(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...redact(base), ...redact(fields) }));
  return {
    debug: (m: string, f?: LogFields) => emit("debug", m, f),
    info: (m: string, f?: LogFields) => emit("info", m, f),
    warn: (m: string, f?: LogFields) => emit("warn", m, f),
    error: (m: string, f?: LogFields) => emit("error", m, f),
    child: (more: LogFields) => makeLogger({ ...base, ...more }, sink),
  };
}
export type Logger = ReturnType<typeof makeLogger>;

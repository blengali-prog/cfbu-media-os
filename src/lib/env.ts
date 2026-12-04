import { z } from "zod";

/** Server-only configuration. Secrets never get a NEXT_PUBLIC_ prefix and never reach the browser. */
const Server = z.object({
  DATABASE_URL: z.string().url(),                       // Supabase pooled connection, service role
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20),
  POST_BRIDGE_API_KEY: z.string().min(10).optional(),   // absent => mock publisher, clearly labeled
  ANTHROPIC_API_KEY: z.string().min(10).optional(),
  PUBLISHING_MODE: z.enum(["live", "mock"]).default("mock"),
  STORAGE_BUCKET: z.string().default("media"),
  // Media intelligence / continuous operation (all optional; features stay off until set)
  PIPELINE_ENABLED: z.enum(["true", "false"]).default("false"),
  GEMINI_API_KEY: z.string().min(10).optional(),
  GEMINI_MODEL: z.string().optional(),
  APIFY_TOKEN: z.string().min(10).optional(),
  APIFY_IMAGE_ACTOR_ID: z.string().optional(),
});

export type ServerEnv = z.infer<typeof Server>;
let cached: ServerEnv | null = null;

export function serverEnv(): ServerEnv {
  if (typeof window !== "undefined") throw new Error("serverEnv() called in the browser");
  if (!cached) cached = Server.parse(process.env);
  if (cached.PUBLISHING_MODE === "live" && !cached.POST_BRIDGE_API_KEY) {
    throw new Error("PUBLISHING_MODE=live requires POST_BRIDGE_API_KEY");
  }
  return cached;
}

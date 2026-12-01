import { NextResponse } from "next/server";
import { z } from "zod";
import { userClient } from "../../../../src/lib/supabase/server";

export const runtime = "nodejs";

const Body = z.object({ brandId: z.string().uuid(), paused: z.boolean() });

/** Per-brand publishing pause. Row-level security only lets brand owners update a brand. */
export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "brandId and paused required" }, { status: 400 });
  const supabase = await userClient();
  const { data, error } = await supabase.from("brands").update({ paused: parsed.data.paused })
    .eq("id", parsed.data.brandId).select("id, paused").single();
  if (error || !data) return NextResponse.json({ error: error?.message ?? "not allowed" }, { status: 403 });
  return NextResponse.json(data);
}

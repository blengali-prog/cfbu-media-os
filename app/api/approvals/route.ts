import { NextResponse } from "next/server";
import { z } from "zod";
import { userClient } from "../../../src/lib/supabase/server";
import { inngest } from "../../../src/inngest/functions";

export const runtime = "nodejs";

const Body = z.object({
  versionId: z.string().uuid(),
  accountIds: z.array(z.string().uuid()).min(1),
  scheduledAt: z.string().datetime().nullable(),   // null = publish now (explicit choice in the UI)
  platformConfig: z.record(z.string(), z.unknown()).default({}),
});

/**
 * Approve one exact version for specific accounts and time.
 * Runs as the signed-in user: the database's approve_version() checks auth.uid() and the
 * owner role, hashes the version, and refuses stale versions or foreign accounts.
 */
export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const { versionId, accountIds, scheduledAt, platformConfig } = parsed.data;

  const supabase = await userClient();
  const { data: user } = await supabase.auth.getUser();
  if (!user.user) return NextResponse.json({ error: "sign in required" }, { status: 401 });

  const { data: approvalId, error } = await supabase.rpc("approve_version", {
    p_version_id: versionId,
    p_account_ids: accountIds,
    p_scheduled_at: scheduledAt,
    p_platform_config: platformConfig,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 409 });

  const { data: approval } = await supabase.from("approvals").select("brand_id").eq("id", approvalId).single();
  await inngest.send({ name: "content/approved", data: { approvalId, brandId: approval?.brand_id } });
  return NextResponse.json({ approvalId });
}

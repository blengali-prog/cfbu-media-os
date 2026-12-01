import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

/**
 * User-scoped client: requests run as the signed-in user, so row-level security and
 * auth.uid() apply. Approvals MUST go through this client (approve_version checks auth.uid()).
 */
export async function userClient() {
  const store = await cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => store.getAll(),
        setAll: (list) => {
          try { list.forEach(({ name, value, options }) => store.set(name, value, options)); } catch { /* read-only in RSC */ }
        },
      },
    },
  );
}

/** Service-role client for storage operations in workers. Never import into client components. */
export function serviceClient() {
  if (typeof window !== "undefined") throw new Error("serviceClient() is server-only");
  return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  });
}

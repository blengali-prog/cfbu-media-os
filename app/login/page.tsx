"use client";
import { useState } from "react";
import { createBrowserClient } from "@supabase/ssr";

export default function Login() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <section className="card" style={{ maxWidth: 420, margin: "40px auto" }}>
      <h2>Sign in</h2>
      {sent ? <p>Check your email for a sign-in link.</p> : (
        <form onSubmit={async (e) => {
          e.preventDefault();
          const supabase = createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
          const { error } = await supabase.auth.signInWithOtp({
            email, options: { emailRedirectTo: `${location.origin}/auth/callback`, shouldCreateUser: false },
          });
          if (error) setError(error.message); else setSent(true);
        }}>
          <input type="email" required placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          <p><button type="submit">Email me a link</button></p>
          {error && <p style={{ color: "var(--bad)" }}>{error}</p>}
        </form>
      )}
    </section>
  );
}

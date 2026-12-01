"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

export function PauseToggle({ brandId, paused }: { brandId: string; paused: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        className="ghost"
        disabled={pending}
        onClick={() => start(async () => {
          setError(null);
          const r = await fetch("/api/controls/pause", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ brandId, paused: !paused }),
          });
          if (!r.ok) setError((await r.json()).error ?? "failed");
          router.refresh();
        })}
      >
        {paused ? "Resume publishing" : "Pause publishing"}
      </button>
      {error && <span style={{ color: "var(--bad)", marginLeft: 8 }}>{error}</span>}
    </>
  );
}

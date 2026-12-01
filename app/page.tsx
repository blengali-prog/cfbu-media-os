import { redirect } from "next/navigation";
import { userClient } from "../src/lib/supabase/server";
import { PauseToggle } from "./pause-toggle";

export const dynamic = "force-dynamic";

const STAGES: Array<[string, string[]]> = [
  ["Research", ["discovered", "researched", "verified", "strategized"]],
  ["In production", ["creative_direction", "in_production", "quality_review", "revision_required"]],
  ["Awaiting approval", ["awaiting_approval"]],
  ["Approved / scheduled", ["approved", "scheduling", "scheduled", "publishing"]],
  ["Published", ["published", "analytics_collection", "learning_complete"]],
  ["Needs attention", ["failed"]],
];

export default async function Dashboard() {
  const supabase = await userClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const [{ data: brands }, { data: items }, { data: system }] = await Promise.all([
    supabase.from("brands").select("id, name, slug, paused, daily_budget_cents, monthly_budget_cents").order("name"),
    supabase.from("content_items").select("brand_id, state"),
    supabase.from("system_controls").select("global_publish_paused").single(),
  ]);
  const mock = (process.env.PUBLISHING_MODE ?? "mock") !== "live";

  return (
    <>
      <h1>Executive dashboard</h1>
      <p className="sub">
        {system?.global_publish_paused ? "All publishing is paused. " : ""}
        Publishing: {mock ? <span className="pill mock">MOCK Post Bridge</span> : <span className="pill">Post Bridge live</span>}
      </p>
      <div className="grid">
        {(brands ?? []).map((b) => {
          const mine = (items ?? []).filter((i) => i.brand_id === b.id);
          return (
            <section className="card" key={b.id}>
              <h2>
                {b.name}
                {b.paused ? <span className="pill paused">paused</span> : <span className="pill">active</span>}
              </h2>
              <table>
                <tbody>
                  {STAGES.map(([label, states]) => (
                    <tr key={label}>
                      <td>{label}</td>
                      <td className="n">{mine.filter((i) => states.includes(i.state)).length}</td>
                    </tr>
                  ))}
                  <tr><td>Daily / monthly budget</td>
                    <td className="n">${(b.daily_budget_cents / 100).toFixed(0)} / ${(b.monthly_budget_cents / 100).toFixed(0)}</td></tr>
                </tbody>
              </table>
              <p style={{ marginTop: 12 }}><PauseToggle brandId={b.id} paused={b.paused} /></p>
            </section>
          );
        })}
        {!brands?.length && <p className="empty">No brands yet. Run the seed script or ask an owner to add you.</p>}
      </div>
    </>
  );
}

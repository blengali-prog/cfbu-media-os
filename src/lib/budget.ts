import type { Sql } from "./publishing/sql-store";

/**
 * Budget guard, checked BEFORE every paid call (model, image, search, render worker).
 * Spend is recorded in cost_ledger in micro-dollars.
 */
export class BudgetExceededError extends Error {
  constructor(readonly brandId: string, readonly window: "day" | "month", readonly spentCents: number, readonly capCents: number) {
    super(`Budget cap reached for brand ${brandId}: ${window} spend $${(spentCents / 100).toFixed(2)} of $${(capCents / 100).toFixed(2)}`);
    this.name = "BudgetExceededError";
  }
}

export interface BudgetStatus { dayCents: number; monthCents: number; dayCap: number; monthCap: number; warn: boolean }

export async function budgetStatus(sql: Sql, brandId: string, now = new Date()): Promise<BudgetStatus> {
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const r = await sql.query<{ day: string; month: string; day_cap: number; month_cap: number }>(
    `select brand_spend_micros($1, $2) as day, brand_spend_micros($1, $3) as month,
            daily_budget_cents as day_cap, monthly_budget_cents as month_cap
       from brands where id = $1`, [brandId, dayStart.toISOString(), monthStart.toISOString()]);
  const row = r.rows[0];
  if (!row) throw new Error(`brand ${brandId} not found`);
  const dayCents = Number(row.day) / 10_000, monthCents = Number(row.month) / 10_000;
  return {
    dayCents, monthCents, dayCap: row.day_cap, monthCap: row.month_cap,
    warn: dayCents >= 0.8 * row.day_cap || monthCents >= 0.8 * row.month_cap,
  };
}

/** Throws if the estimated cost of the next call would cross a cap. */
export async function assertBudget(sql: Sql, brandId: string, estimateMicros: number) {
  const s = await budgetStatus(sql, brandId);
  const est = estimateMicros / 10_000;
  if (s.dayCents + est > s.dayCap) throw new BudgetExceededError(brandId, "day", s.dayCents, s.dayCap);
  if (s.monthCents + est > s.monthCap) throw new BudgetExceededError(brandId, "month", s.monthCents, s.monthCap);
  return s;
}

export async function recordSpend(sql: Sql, brandId: string, category: string, micros: number, agentRunId?: number, note?: string) {
  await sql.query(`insert into cost_ledger (brand_id, category, amount_micros, agent_run_id, note) values ($1,$2,$3,$4,$5)`,
    [brandId, category, Math.round(micros), agentRunId ?? null, note ?? null]);
}

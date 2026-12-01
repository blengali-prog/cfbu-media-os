import postgres from "postgres";
import type { Sql } from "./publishing/sql-store";
import { serverEnv } from "./env";

/**
 * Worker database access (service role). Row-level security is bypassed for workers,
 * but every enforcement TRIGGER still applies — workers cannot approve, cannot skip the
 * approval gate, and cannot publish while paused.
 */
let client: ReturnType<typeof postgres> | null = null;

function pg() {
  if (!client) client = postgres(serverEnv().DATABASE_URL, { max: 3, prepare: false, idle_timeout: 20 });
  return client;
}

const wrap = (q: postgres.Sql | postgres.TransactionSql): Sql => ({
  async query(text, params = []) {
    const rows = await q.unsafe(text, params as any[]);
    return { rows: rows as any[] };
  },
  async transaction(fn) {
    if ("savepoint" in q) throw new Error("nested transactions are not used");
    return (q as postgres.Sql).begin((tx) => fn(wrap(tx))) as any;
  },
});

export const db = (): Sql => wrap(pg());

/** Run work as a named agent so audit rows and transitions record who acted. */
export async function asAgent<T>(agent: string, fn: (tx: Sql) => Promise<T>): Promise<T> {
  return db().transaction(async (tx) => {
    await tx.query(`select set_config('app.actor', $1, true)`, [agent]);
    return fn(tx);
  });
}

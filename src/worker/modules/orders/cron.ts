import type { Env } from "../../env";
import { cancelOrders } from "./cancel";

// Keeps each run to one SELECT and one batch, well inside the 50 queries per invocation limit.
export async function runOrderCron(env: Env, ctx: Pick<ExecutionContext, "waitUntil">): Promise<void> {
  const { results } = await env.DB.prepare(
    "SELECT id FROM orders WHERE status IN ('awaiting_payment', 'pending') AND expires_at < ? LIMIT 10",
  )
    .bind(Date.now())
    .all<{ id: number }>();
  await cancelOrders(env, ctx, results.map((r) => r.id), ["awaiting_payment", "pending"]);
}

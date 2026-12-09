import type { Env } from "../../env";
import { cancelOrder } from "./cancel";

export async function runOrderCron(env: Env, ctx: Pick<ExecutionContext, "waitUntil">): Promise<void> {
  const { results } = await env.DB.prepare(
    "SELECT id FROM orders WHERE status = 'awaiting_payment' AND expires_at < ? LIMIT 50",
  )
    .bind(Date.now())
    .all<{ id: number }>();
  for (const { id } of results) await cancelOrder(env, ctx, id, ["awaiting_payment"]);
}

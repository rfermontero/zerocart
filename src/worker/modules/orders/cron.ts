import type { Env } from "../../env";
import { getSetting } from "../../lib/settings";
import { isOpen, type Hours } from "../rules/hours";
import { cancelOrders } from "./cancel";
import { captureOrder } from "./capture";

const EXPIRIES_PER_RUN = 10;
// Each capture costs a Stripe call and a few queries; five keep the run inside the 50 queries per invocation limit.
const CAPTURES_PER_RUN = 5;

// Keeps each run to a handful of queries, well inside the 50 queries per invocation limit.
export async function runOrderCron(env: Env, ctx: Pick<ExecutionContext, "waitUntil">): Promise<void> {
  const now = Date.now();
  const { results } = await env.DB.prepare(
    "SELECT id FROM orders WHERE status IN ('awaiting_payment', 'pending') AND expires_at < ? LIMIT 10",
  )
    .bind(now)
    .all<{ id: number }>();
  await cancelOrders(env, ctx, results.map((r) => r.id), ["awaiting_payment", "pending"]);

  // Charge at opening: only while the shop is open, and only what is already due.
  const hours = await getSetting<Hours | null>(env.DB, "hours", null);
  if (hours && !isOpen(new Date(now), hours)) return;
  const { results: due } = await env.DB.prepare(
    "SELECT id FROM orders WHERE status = 'awaiting_capture' AND capture_at IS NOT NULL AND capture_at <= ? ORDER BY capture_at LIMIT ?",
  )
    .bind(now, CAPTURES_PER_RUN)
    .all<{ id: number }>();
  for (const order of due) await captureOrder(env, ctx, order.id);
}

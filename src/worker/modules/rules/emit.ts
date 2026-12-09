import type { Env } from "../../env";
import type { OrderEvent } from "./config";
import { secondsUntilStoreOpens } from "./hours";
import { runAction } from "./queue";

export type { OrderEvent } from "./config";

// A failed notification never affects the order, so this never throws into the caller.
export async function emitOrderEvent(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  event: OrderEvent,
  orderId: number,
): Promise<void> {
  try {
    const { results: rules } = await env.DB.prepare("SELECT id, respect_hours FROM order_rules WHERE event = ? AND enabled = 1")
      .bind(event)
      .all<{ id: number; respect_hours: number }>();
    if (rules.length === 0) return;

    const openIn = rules.some((r) => r.respect_hours) ? await secondsUntilStoreOpens(env.DB) : 0;
    const now = Date.now();
    const inserted = await env.DB.batch(
      rules.map((r) =>
        env.DB.prepare(
          "INSERT INTO action_runs (order_id, rule_id, event, status, attempts, created_at, updated_at) VALUES (?, ?, ?, 'queued', 0, ?, ?)",
        ).bind(orderId, r.id, event, now, now),
      ),
    );
    const runs = inserted.map((res, i) => ({
      runId: res.meta.last_row_id as number,
      delaySeconds: rules[i].respect_hours ? openIn : 0,
    }));

    const enqueued = env.ACTIONS
      ? await env.ACTIONS.sendBatch(runs.map((r) => ({ body: { runId: r.runId }, delaySeconds: r.delaySeconds }))).then(
          () => true,
          (err) => {
            console.error("rule runs not enqueued, running inline", err);
            return false;
          },
        )
      : false;
    // shortcut: without Queues (or if enqueue fails) delayed rules run now, not at opening, and nothing is retried.
    if (!enqueued) ctx.waitUntil(Promise.all(runs.map((r) => runAction(env, r.runId, 1))));
  } catch (err) {
    console.error("order rules not emitted", event, orderId, err);
  }
}

import type { Env } from "../../env";
import { queuesCustomerEmail } from "./customer-email";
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
    const customer = await queuesCustomerEmail(env.DB, event, orderId);
    if (rules.length === 0 && !customer) return;

    const openIn = rules.some((r) => r.respect_hours) ? await secondsUntilStoreOpens(env.DB) : 0;
    const targets = [
      ...rules.map((r) => ({ ruleId: r.id, delaySeconds: r.respect_hours ? openIn : 0 })),
      ...(customer ? [{ ruleId: null, delaySeconds: 0 }] : []),
    ];
    const now = Date.now();
    const inserted = await env.DB.batch(
      targets.map((t) =>
        env.DB.prepare(
          "INSERT INTO action_runs (order_id, rule_id, kind, event, status, attempts, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', 0, ?, ?)",
        ).bind(orderId, t.ruleId, t.ruleId === null ? "customer_email" : "rule", event, now, now),
      ),
    );
    const runs = inserted.map((res, i) => ({ runId: res.meta.last_row_id as number, delaySeconds: targets[i].delaySeconds }));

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

import type { Env } from "../../env";
import { deliver, loadOrder, PermanentError } from "./actions";
import type { OrderEvent, RuleAction } from "./config";

export const MAX_ATTEMPTS = 5;
const backoffSeconds = (attempts: number) => 60 * 2 ** (attempts - 1);

// One delivery attempt. Returns the retry delay in seconds, or null when the run is final.
export async function runAction(env: Env, runId: number, maxAttempts: number): Promise<number | null> {
  const run = await env.DB.prepare("SELECT order_id, rule_id, status, attempts FROM action_runs WHERE id = ?")
    .bind(runId)
    .first<{ order_id: number; rule_id: number | null; status: string; attempts: number }>();
  if (!run || run.status === "sent" || run.status === "failed") return null;

  const attempts = run.attempts + 1;
  const rule =
    run.rule_id === null
      ? null
      : await env.DB.prepare("SELECT event, action, config FROM order_rules WHERE id = ?")
          .bind(run.rule_id)
          .first<{ event: OrderEvent; action: RuleAction; config: string }>();
  const order = await loadOrder(env.DB, run.order_id);

  try {
    if (!rule) throw new PermanentError("rule was deleted");
    if (!order) throw new PermanentError("order was deleted");
    await deliver(env, { event: rule.event, action: rule.action, config: JSON.parse(rule.config) }, order);
    await record(env.DB, runId, "sent", attempts, null);
    return null;
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    if (err instanceof PermanentError || attempts >= maxAttempts) {
      await record(env.DB, runId, "failed", attempts, message);
      return null;
    }
    await record(env.DB, runId, "retrying", attempts, message);
    return backoffSeconds(attempts);
  }
}

async function record(db: D1Database, runId: number, status: string, attempts: number, lastError: string | null) {
  await db
    .prepare("UPDATE action_runs SET status = ?, attempts = ?, last_error = ?, updated_at = ? WHERE id = ?")
    .bind(status, attempts, lastError, Date.now(), runId)
    .run();
}

export async function handleRuleQueue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  await Promise.all(
    batch.messages.map(async (msg) => {
      const runId = (msg.body as { runId?: unknown } | null)?.runId;
      if (typeof runId !== "number") return msg.ack();
      try {
        const delay = await runAction(env, runId, MAX_ATTEMPTS);
        if (delay === null) msg.ack();
        else msg.retry({ delaySeconds: delay });
      } catch (err) {
        console.error("rule run could not be recorded", runId, err);
        msg.retry();
      }
    }),
  );
}

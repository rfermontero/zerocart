import type { Env } from "../../env";
import { deliver, loadOrder, PermanentError } from "./actions";
import { type CustomerEvent, sendCustomerEmail } from "./customer-email";
import type { OrderEvent, RuleAction } from "./config";
import { secondsUntilStoreOpens } from "./hours";

export const MAX_ATTEMPTS = 5;
const backoffSeconds = (attempts: number) => 60 * 2 ** (attempts - 1);

// One delivery attempt. Returns the retry delay in seconds, or null when the run is final.
// At-least-once: the attempt is counted before the send, so a crash mid-send may repeat it on redelivery.
export async function runAction(env: Env, runId: number, maxAttempts: number): Promise<number | null> {
  const run = await env.DB.prepare("SELECT order_id, rule_id, kind, event FROM action_runs WHERE id = ?")
    .bind(runId)
    .first<{ order_id: number; rule_id: number | null; kind: string; event: string }>();
  if (!run) return null;

  const claimed = await env.DB.prepare(
    "UPDATE action_runs SET status = 'retrying', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status IN ('queued', 'retrying') RETURNING attempts",
  )
    .bind(Date.now(), runId)
    .first<{ attempts: number }>();
  if (!claimed) return null;
  const attempts = claimed.attempts;

  const rule =
    run.rule_id === null
      ? null
      : await env.DB.prepare("SELECT event, action, config FROM order_rules WHERE id = ?")
          .bind(run.rule_id)
          .first<{ event: OrderEvent; action: RuleAction; config: string }>();
  const order = await loadOrder(env.DB, run.order_id);

  try {
    if (!order) throw new PermanentError("order was deleted");
    if (run.kind === "customer_email") await sendCustomerEmail(env, run.event as CustomerEvent, order);
    else {
      if (!rule) throw new PermanentError("rule was deleted");
      await deliver(env, { event: rule.event, action: rule.action, config: JSON.parse(rule.config) }, order);
    }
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

// Seconds to wait while the store is closed for a rule that respects hours. Re-checked on every delivery,
// so a closure longer than Queues' 12 h delay is simply waited out in steps.
async function holdSeconds(env: Env, runId: number): Promise<number> {
  const row = await env.DB.prepare("SELECT r.respect_hours FROM action_runs a JOIN order_rules r ON r.id = a.rule_id WHERE a.id = ?")
    .bind(runId)
    .first<{ respect_hours: number }>();
  return row?.respect_hours ? secondsUntilStoreOpens(env.DB) : 0;
}

export async function handleRuleQueue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  await Promise.all(
    batch.messages.map(async (msg) => {
      const runId = (msg.body as { runId?: unknown } | null)?.runId;
      if (typeof runId !== "number") return msg.ack();
      try {
        const hold = await holdSeconds(env, runId);
        if (hold > 0) return msg.retry({ delaySeconds: hold });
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

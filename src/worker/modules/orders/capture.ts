import type { Env } from "../../env";
import { invoiceSettings, invoiceStatements } from "../invoices/issue";
import { StripeError, stripeRequest } from "../payments/stripe";
import { stripeSecretKey } from "../payments/stripe-settings";
import { emitOrderEvent } from "../rules/emit";
import { cancelOrders } from "./cancel";

export type CaptureOutcome = "paid" | "cancelled" | "retry" | "not_capturable" | "not_configured";

// Stripe reports a capture that already happened as an error; it is the outcome we wanted.
const alreadyCaptured = (err: unknown) =>
  err instanceof Error && (("code" in err && err.code === "charge_already_captured") || /already (been )?captured/i.test(err.message));

const notify = (env: Env, ctx: Pick<ExecutionContext, "waitUntil">, event: "order.paid" | "order.needs_review", id: number) =>
  ctx.waitUntil(emitOrderEvent(env, ctx, event, id).catch(() => {}));

// As in mark-paid: the paid transition and its invoice are one batch, so a paid order never lacks one by accident.
async function markPaid(env: Env, ctx: Pick<ExecutionContext, "waitUntil">, id: number): Promise<CaptureOutcome> {
  const db = env.DB;
  const paidAt = Date.now();
  const update = db
    .prepare("UPDATE orders SET status = 'paid', paid_at = ?, capture_at = NULL WHERE id = ? AND status = 'awaiting_capture'")
    .bind(paidAt, id);
  let invoice: D1PreparedStatement[] = [];
  if ((await invoiceSettings(db)) !== null) {
    try {
      invoice = await invoiceStatements(db, id, paidAt);
    } catch (err) {
      console.error("invoice not issued", id, err instanceof Error ? err.message : String(err));
    }
  }
  const [r] = await db.batch([update, ...invoice]);
  if (r.meta.changes === 0) return "not_capturable";
  notify(env, ctx, "order.paid", id);
  return "paid";
}

// A dead authorization must give the stock back exactly once, so it goes through the cancel path, and the order is
// left for the merchant instead of disappearing into "cancelled".
async function cancelAndReview(env: Env, ctx: Pick<ExecutionContext, "waitUntil">, id: number): Promise<CaptureOutcome> {
  const cancelled = await cancelOrders(env, ctx, [id], ["awaiting_capture"], { expireSession: false });
  if (cancelled.length === 0) return "not_capturable";
  await env.DB.prepare("UPDATE orders SET status = 'needs_review' WHERE id = ? AND status = 'cancelled'").bind(id).run();
  notify(env, ctx, "order.needs_review", id);
  return "cancelled";
}

// Charges the authorization parked by the webhook (capture_method=manual).
export async function captureOrder(env: Env, ctx: Pick<ExecutionContext, "waitUntil">, id: number): Promise<CaptureOutcome> {
  const order = await env.DB.prepare("SELECT stripe_payment_intent FROM orders WHERE id = ? AND status = 'awaiting_capture'")
    .bind(id)
    .first<{ stripe_payment_intent: string | null }>();
  if (!order?.stripe_payment_intent) return "not_capturable";
  const key = await stripeSecretKey(env).catch(() => null);
  if (!key) return "not_configured";
  try {
    // The idempotency key makes a repeated run (or a retried click) charge the card only once.
    await stripeRequest(key, "POST", `/payment_intents/${order.stripe_payment_intent}/capture`, undefined, `capture-${id}`);
  } catch (err) {
    if (alreadyCaptured(err)) return markPaid(env, ctx, id);
    // Only a refusal is final: an outage or a timeout may work on the next run, and cancelling would lose the sale.
    if (!(err instanceof StripeError) || err.status >= 500) {
      console.error("card capture not completed, retrying later", id, err instanceof Error ? err.message : String(err));
      return "retry";
    }
    console.error("card capture refused, cancelling the order", id, err.message);
    return cancelAndReview(env, ctx, id);
  }
  return markPaid(env, ctx, id);
}

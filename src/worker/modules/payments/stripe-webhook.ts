import type { Context } from "hono";
import type { AppEnv } from "../../env";
import { decryptSecret } from "../../lib/secrets";
import { getSetting } from "../../lib/settings";
import { cancelOrders } from "../orders/cancel";
import { emitOrderEvent, type OrderEvent } from "../rules/emit";
import { verifyStripeSignature } from "./stripe";

type StripeEvent = { id: string; type: string; data: { object: Record<string, any> } };

const MAX_PAYLOAD_CHARS = 64 * 1024;

export async function stripeWebhook(c: Context<AppEnv>) {
  const payload = await c.req.text();
  if (payload.length > MAX_PAYLOAD_CHARS) return c.json({ error: "payload_too_large" }, 413);
  const stored = await getSetting<string | null>(c.env.DB, "payments.stripe.webhook_secret", null);
  if (!stored) return c.json({ error: "not_configured" }, 400);
  const secret = await decryptSecret(c.env, stored);
  if (!(await verifyStripeSignature(secret, c.req.header("stripe-signature") ?? null, payload))) {
    return c.json({ error: "invalid_signature" }, 400);
  }

  const event = JSON.parse(payload) as StripeEvent;
  const db = c.env.DB;
  const fresh = await db.prepare("INSERT OR IGNORE INTO stripe_events (id, received_at) VALUES (?, ?)").bind(event.id, Date.now()).run();
  if (fresh.meta.changes === 0) return c.json({ received: true, duplicate: true });
  try {
    await apply(c, event);
  } catch (err) {
    // Forget the event so Stripe's retry is processed rather than skipped as a duplicate.
    await db.prepare("DELETE FROM stripe_events WHERE id = ?").bind(event.id).run();
    throw err;
  }
  return c.json({ received: true });
}

const notify = (c: Context<AppEnv>, event: OrderEvent, id: number) =>
  c.executionCtx.waitUntil(emitOrderEvent(c.env, c.executionCtx, event, id).catch(() => {}));

async function apply(c: Context<AppEnv>, event: StripeEvent) {
  const db = c.env.DB;
  const o = event.data.object;
  switch (event.type) {
    case "checkout.session.completed": {
      if (o.payment_status !== "paid") return;
      const details = o.customer_details ?? {};
      const shipping = o.collected_information?.shipping_details ?? o.shipping_details ?? null;
      const a = shipping?.address;
      const address = a
        ? JSON.stringify({ line1: a.line1 ?? "", line2: a.line2 ?? "", city: a.city ?? "", postal_code: a.postal_code ?? "", province: a.state ?? "", country: a.country ?? "" })
        : null;
      // A session paid after its order was cancelled (stock released) still counts as money received: review it.
      const row = await db
        .prepare(
          `UPDATE orders SET status = CASE WHEN status = 'pending' THEN 'paid' ELSE 'needs_review' END, paid_at = ?,
             stripe_payment_intent = ?, total_cents = ?, email = ?, customer_name = ?, phone = ?, shipping = ?
           WHERE stripe_session_id = ? AND status IN ('pending', 'cancelled') RETURNING id, status`,
        )
        .bind(Date.now(), o.payment_intent, o.amount_total, details.email ?? o.customer_email ?? null, details.name ?? shipping?.name ?? null, details.phone ?? null, address, o.id)
        .first<{ id: number; status: string }>();
      if (row) notify(c, row.status === "paid" ? "order.paid" : "order.needs_review", row.id);
      return;
    }
    case "checkout.session.expired": {
      const row = await db.prepare("SELECT id FROM orders WHERE stripe_session_id = ?").bind(o.id).first<{ id: number }>();
      // The session has just expired on the Stripe side, so there is nothing to expire.
      if (row) await cancelOrders(c.env, c.executionCtx, [row.id], ["pending"], { expireSession: false });
      return;
    }
    case "charge.refunded": {
      if (o.refunded !== true) return;
      const row = await db
        .prepare("UPDATE orders SET status = 'refunded' WHERE stripe_payment_intent = ? AND status IN ('paid', 'shipped', 'needs_review') RETURNING id")
        .bind(o.payment_intent)
        .first<{ id: number }>();
      if (row) notify(c, "order.refunded", row.id);
      return;
    }
  }
}

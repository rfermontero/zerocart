import type { Context } from "hono";
import type { AppEnv } from "../../env";
import { decryptSecret } from "../../lib/secrets";
import { getSetting } from "../../lib/settings";
import { cancelOrders } from "../orders/cancel";
import { invoiceSettings, invoiceStatements } from "../invoices/issue";
import { emitOrderEvent, type OrderEvent } from "../rules/emit";
import { verifyStripeSignature } from "./stripe";

type StripeEvent = { id: string; type: string; data: { object: Record<string, any> } };

const MAX_PAYLOAD_BYTES = 256 * 1024;

export async function stripeWebhook(c: Context<AppEnv>) {
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength > MAX_PAYLOAD_BYTES) return c.json({ error: "invalid_payload" }, 400);
  const payload = new TextDecoder().decode(bytes);
  const stored = await getSetting<string | null>(c.env.DB, "payments.stripe.webhook_secret", null);
  if (!stored) return c.json({ error: "not_configured" }, 400);
  const secret = await decryptSecret(c.env, stored);
  if (!(await verifyStripeSignature(secret, c.req.header("stripe-signature") ?? null, payload))) {
    return c.json({ error: "invalid_signature" }, 400);
  }

  let event: StripeEvent;
  try {
    event = JSON.parse(payload);
  } catch {
    return c.json({ error: "invalid_payload" }, 400);
  }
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

// Runs after the paid transition; the invoice itself is written in that transition's batch.
const onPaid = (c: Context<AppEnv>, orderId: number) => notify(c, "order.paid", orderId);

// Matched by session id, or by the order id we put in the session metadata if the session id was never saved.
const orderIdOf = (o: Record<string, any>) => Number(o.metadata?.order_id) || null;

async function apply(c: Context<AppEnv>, event: StripeEvent) {
  const db = c.env.DB;
  const o = event.data.object;
  switch (event.type) {
    case "checkout.session.completed": {
      if (o.payment_status !== "paid" && o.payment_status !== "no_payment_required" && o.payment_status !== "unpaid") return;
      const details = o.customer_details ?? {};
      const shipping = o.collected_information?.shipping_details ?? o.shipping_details ?? null;
      const a = shipping?.address;
      const address = a
        ? JSON.stringify({ line1: a.line1 ?? "", line2: a.line2 ?? "", city: a.city ?? "", postal_code: a.postal_code ?? "", province: a.state ?? "", country: a.country ?? "" })
        : null;
      // Manual capture (after hours): the card is authorized but not charged, so the order waits for the cron to
      // capture it at opening. No paid transition, no invoice, and the stock stays reserved.
      if (o.payment_status === "unpaid") {
        if (!o.payment_intent) return;
        await db
          .prepare(
            `UPDATE orders SET status = 'awaiting_capture', stripe_payment_intent = ?, email = ?, customer_name = ?, phone = ?,
               shipping = ?, stripe_session_id = ?
             WHERE (stripe_session_id = ? OR id = ?) AND status = 'pending'`,
          )
          .bind(o.payment_intent, details.email ?? o.customer_email ?? null, details.name ?? shipping?.name ?? null, details.phone ?? null, address, o.id, o.id, orderIdOf(o))
          .run();
        return;
      }
      // A session paid after its order was cancelled (stock released) still counts as money received: review it.
      const target = await db
        .prepare("SELECT id, status, total_cents FROM orders WHERE (stripe_session_id = ? OR id = ?) AND status IN ('pending', 'cancelled')")
        .bind(o.id, orderIdOf(o))
        .first<{ id: number; status: string; total_cents: number }>();
      if (!target) return;
      const paidAt = Date.now();
      // As in mark-paid: the invoice is one statement in the same batch, pending without settings. It is also left
      // pending when Stripe charged another amount (a promotion code): the invoice snapshot has no discount line.
      const issuable = target.status === "pending" && o.amount_total === target.total_cents && (await invoiceSettings(db)) !== null;
      // A snapshot that cannot be built (bad data, lines that do not add up) must not block the payment: it stays pending.
      let invoice: D1PreparedStatement[] = [];
      if (issuable) {
        try {
          invoice = await invoiceStatements(db, target.id, paidAt);
        } catch (err) {
          console.error("invoice not issued", target.id, err instanceof Error ? err.message : String(err));
        }
      }
      const [r] = await db.batch([
        db
          .prepare(
            `UPDATE orders SET status = CASE WHEN status = 'pending' THEN 'paid' ELSE 'needs_review' END, paid_at = ?,
               stripe_payment_intent = ?, total_cents = ?, email = ?, customer_name = ?, phone = ?, shipping = ?, stripe_session_id = ?
             WHERE id = ? AND status IN ('pending', 'cancelled') RETURNING id, status`,
          )
          .bind(paidAt, o.payment_intent ?? null, o.amount_total, details.email ?? o.customer_email ?? null, details.name ?? shipping?.name ?? null,
            details.phone ?? null, address, o.id, target.id),
        ...invoice,
      ]);
      const row = (r.results as { id: number; status: string }[])[0];
      if (!row) return;
      if (row.status === "paid") onPaid(c, row.id);
      else notify(c, "order.needs_review", row.id);
      return;
    }
    case "checkout.session.expired": {
      const row = await db.prepare("SELECT id FROM orders WHERE stripe_session_id = ? OR id = ?").bind(o.id, orderIdOf(o)).first<{ id: number }>();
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

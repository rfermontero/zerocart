import { Hono, type Context } from "hono";
import type { AppEnv } from "../../env";
import { requireAdmin } from "../../lib/require-admin";
import { fail, int, onInvalid, text } from "../checkout/validate";
import { emitOrderEvent, type OrderEvent } from "../rules/emit";
import { invoiceSettings, invoiceStatements } from "../invoices/issue";
import { cancelOrders } from "./cancel";
import { captureOrder } from "./capture";
import { stripeRequest } from "../payments/stripe";
import { stripeSecretKey } from "../payments/stripe-settings";

const STATUSES = ["pending", "awaiting_payment", "awaiting_capture", "paid", "shipped", "cancelled", "refunded", "needs_review"];
const REFUNDABLE = ["paid", "shipped", "needs_review"];

const orders = new Hono<AppEnv>();
orders.use("*", requireAdmin);
orders.onError(onInvalid);

const idParam = (c: Context<AppEnv>) => int(Number(c.req.param("id")), 1, 2147483647, "id");

async function rejected(c: Context<AppEnv>, id: number) {
  const row = await c.env.DB.prepare("SELECT status FROM orders WHERE id = ?").bind(id).first<{ status: string }>();
  return row ? c.json({ error: "invalid_transition", status: row.status }, 409) : c.json({ error: "not_found" }, 404);
}

orders.get("/", async (c) => {
  const status = c.req.query("status");
  if (status && !STATUSES.includes(status)) fail("unknown status");
  const page = int(Number(c.req.query("page") ?? 1), 1, 100000, "page");
  const limit = int(Number(c.req.query("limit") ?? 20), 1, 100, "limit");
  const where = status ? "WHERE status = ?" : "";
  const binds = status ? [status] : [];
  const db = c.env.DB;
  const [{ results }, count] = await Promise.all([
    db
      .prepare(
        `SELECT id, number, status, payment_method, customer_name, total_cents, currency, after_hours, capture_at, created_at
         FROM orders ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
      )
      .bind(...binds, limit, (page - 1) * limit)
      .all(),
    db.prepare(`SELECT COUNT(*) AS n FROM orders ${where}`).bind(...binds).first<{ n: number }>(),
  ]);
  return c.json({ orders: results, total: count?.n ?? 0, page, limit });
});

orders.get("/:id", async (c) => {
  const id = idParam(c);
  const order = await c.env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(id).first<Record<string, string>>();
  if (!order) return c.json({ error: "not_found" }, 404);
  const { results: items } = await c.env.DB.prepare(
    "SELECT variant_id, name, options, unit_price_cents, vat_rate_bp, quantity FROM order_items WHERE order_id = ? ORDER BY rowid",
  )
    .bind(id)
    .all();
  return c.json({ order: { ...order, shipping: order.shipping ? JSON.parse(order.shipping) : null }, items });
});

async function applied(c: Context<AppEnv>, id: number, changes: number, event: OrderEvent, extra: Record<string, string> = {}) {
  if (changes === 0) return rejected(c, id);
  c.executionCtx.waitUntil(emitOrderEvent(c.env, c.executionCtx, event, id).catch(() => {}));
  return c.json({ ok: true, id, ...extra });
}

orders.post("/:id/mark-paid", async (c) => {
  const id = idParam(c);
  const db = c.env.DB;
  const paidAt = Date.now();
  // One batch: the status change and its invoice commit together or not at all. Without invoice settings the invoice stays pending.
  const issuable = (await invoiceSettings(db)) !== null;
  const update = db.prepare("UPDATE orders SET status = 'paid', paid_at = ? WHERE id = ? AND status = 'awaiting_payment'").bind(paidAt, id);
  const invoice = issuable ? await invoiceStatements(db, id, paidAt) : [];
  const [r] = await db.batch([update, ...invoice]);
  return applied(c, id, r.meta.changes, "order.paid", { invoice: issuable ? "issued" : "pending" });
});

orders.post("/:id/mark-shipped", async (c) => {
  const id = idParam(c);
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const tracking = body.tracking == null ? null : text(body.tracking, 1, 100, "tracking");
  const r = await c.env.DB.prepare("UPDATE orders SET status = 'shipped', shipped_at = ?, tracking = ? WHERE id = ? AND status = 'paid'")
    .bind(Date.now(), tracking, id)
    .run();
  return applied(c, id, r.meta.changes, "order.shipped");
});

orders.post("/:id/cancel", async (c) => {
  const id = idParam(c);
  const cancelled = await cancelOrders(c.env, c.executionCtx, [id], ["awaiting_payment", "paid"]);
  return cancelled.length ? c.json({ ok: true, id }) : rejected(c, id);
});

// Charges an authorization that is waiting for the shop to open, through the same path the cron uses.
orders.post("/:id/capture-now", async (c) => {
  const id = idParam(c);
  const outcome = await captureOrder(c.env, c.executionCtx, id);
  if (outcome === "not_configured") return c.json({ error: "stripe_not_configured" }, 409);
  if (outcome === "retry") return c.json({ error: "stripe_error" }, 502);
  if (outcome === "not_capturable") return rejected(c, id);
  return c.json({ ok: outcome === "paid", id, outcome });
});

orders.post("/:id/refund", async (c) => {
  const id = idParam(c);
  const order = await c.env.DB.prepare("SELECT status, payment_method, stripe_payment_intent FROM orders WHERE id = ?")
    .bind(id)
    .first<{ status: string; payment_method: string; stripe_payment_intent: string | null }>();
  if (!order) return c.json({ error: "not_found" }, 404);
  if (order.payment_method !== "stripe" || !order.stripe_payment_intent || !REFUNDABLE.includes(order.status)) {
    return c.json({ error: "invalid_transition", status: order.status }, 409);
  }
  const key = await stripeSecretKey(c.env);
  if (!key) return c.json({ error: "stripe_not_configured" }, 409);
  try {
    // The idempotency key makes a double click or a retry refund only once.
    await stripeRequest(key, "POST", "/refunds", { payment_intent: order.stripe_payment_intent }, `refund-${id}`);
  } catch (err) {
    return c.json({ error: "stripe_error", message: err instanceof Error ? err.message : String(err) }, 502);
  }
  const r = await c.env.DB.prepare(`UPDATE orders SET status = 'refunded' WHERE id = ? AND status IN (${REFUNDABLE.map(() => "?").join(",")})`)
    .bind(id, ...REFUNDABLE)
    .run();
  return applied(c, id, r.meta.changes, "order.refunded");
});

export default orders;

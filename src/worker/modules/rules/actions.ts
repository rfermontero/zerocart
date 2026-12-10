import type { Env } from "../../env";
import { getSetting } from "../../lib/settings";
import { money, renderTemplate, type OrderEvent, type RuleAction } from "./config";

export type OrderView = {
  id: number;
  number: string;
  public_token: string | null;
  status: string;
  payment_method: string;
  email: string | null;
  customer_name: string | null;
  phone: string | null;
  shipping: Record<string, unknown> | null;
  tracking: string | null;
  after_hours: boolean;
  subtotal_cents: number;
  shipping_cents: number;
  total_cents: number;
  currency: string;
  items: { name: string; options: Record<string, unknown>; quantity: number; unit_price_cents: number }[];
};

// Retrying cannot fix it (missing config, missing key, deleted data): the run fails at once.
export class PermanentError extends Error {}

type Rule = { event: OrderEvent; action: RuleAction; config: Record<string, unknown> };

export async function loadOrder(db: D1Database, id: number): Promise<OrderView | null> {
  const row = await db
    .prepare(
      "SELECT id, number, public_token, status, payment_method, email, customer_name, phone, shipping, tracking, after_hours, subtotal_cents, shipping_cents, total_cents, currency FROM orders WHERE id = ?",
    )
    .bind(id)
    .first<Omit<OrderView, "items" | "after_hours" | "shipping"> & { after_hours: number; shipping: string | null }>();
  if (!row) return null;
  const { results } = await db
    .prepare("SELECT name, options, quantity, unit_price_cents FROM order_items WHERE order_id = ? ORDER BY rowid")
    .bind(id)
    .all<{ name: string; options: string; quantity: number; unit_price_cents: number }>();
  return {
    ...row,
    after_hours: row.after_hours === 1,
    shipping: row.shipping ? JSON.parse(row.shipping) : null,
    items: results.map((i) => ({ ...i, options: JSON.parse(i.options) })),
  };
}

export async function deliver(env: Env, rule: Rule, order: OrderView): Promise<void> {
  const config = rule.config;
  switch (rule.action) {
    case "webhook":
      return postWebhook(rule.event, order, config.url as string, config.secret as string);
    case "email": {
      const from = await senderAddress(env);
      const message = orderMessage(rule.event, order, (await getSetting<{ url?: string }>(env.DB, "store", {})).url);
      return sendMerchantEmail(env, { from, to: config.to as string[], ...message });
    }
    case "customer_email": {
      if (!env.RESEND_API_KEY) throw new PermanentError("customer email needs RESEND_API_KEY");
      if (!order.email) throw new PermanentError("order has no customer email");
      const from = await senderAddress(env);
      return sendResend(env, {
        from,
        to: [order.email],
        subject: renderTemplate(config.subject_template as string, order),
        text: renderTemplate(config.body_template as string, order),
      });
    }
  }
}

export async function senderAddress(env: Env): Promise<string> {
  const { from } = await getSetting<{ from?: string }>(env.DB, "email", {});
  if (!from) throw new PermanentError("set the email.from setting to a sender on your Cloudflare-verified domain");
  return from;
}

async function sendMerchantEmail(env: Env, msg: Mail & { to: string[] }): Promise<void> {
  if (env.EMAIL) {
    await env.EMAIL.send(msg);
  } else if (env.RESEND_API_KEY) {
    await sendResend(env, msg);
  } else {
    throw new PermanentError("no email transport: bind send_email as EMAIL or set RESEND_API_KEY");
  }
}

export type Mail = { from: string; subject: string; text: string; html?: string };

export async function sendResend(env: Env, msg: Mail & { to: string[] }): Promise<void> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify(msg),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`resend responded ${res.status}`);
}

function storeOrigin(storeUrl: string): string {
  try {
    return new URL(storeUrl).origin;
  } catch {
    throw new PermanentError("store.url is not a valid URL");
  }
}

const esc = (s: unknown) =>
  String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

function orderMessage(event: OrderEvent, order: OrderView, storeUrl?: string): Omit<Mail, "from"> & { html: string } {
  const fields: [string, string][] = [
    ["Order", order.number],
    ["Event", event],
    ["Status", order.status],
    ["Payment", order.payment_method],
    ["Subtotal", money(order.subtotal_cents, order.currency)],
    ["Shipping", money(order.shipping_cents, order.currency)],
    ["Total", money(order.total_cents, order.currency)],
    ["Customer", [order.customer_name, order.email, order.phone].filter(Boolean).join(", ")],
    ["Shipping address", Object.values(order.shipping ?? {}).filter((v) => typeof v === "string").join(", ")],
  ];
  const items = order.items.map(
    (i) =>
      `${i.quantity} × ${i.name}${Object.keys(i.options).length ? ` (${Object.entries(i.options).map(([k, v]) => `${k}: ${v}`).join(", ")})` : ""} — ${money(i.unit_price_cents * i.quantity, order.currency)}`,
  );
  const note = order.after_hours ? "Placed outside opening hours: it will be prepared when the store opens." : "";
  const link = storeUrl ? `${storeOrigin(storeUrl)}/admin/#/orders/${order.id}` : "";
  return {
    subject: `Order ${order.number}: ${event}`,
    text: [...fields.map(([k, v]) => `${k}: ${v}`), "", "Items:", ...items.map((i) => `- ${i}`), note, link].filter(Boolean).join("\n"),
    html: [
      ...fields.map(([k, v]) => `<p><strong>${esc(k)}:</strong> ${esc(v)}</p>`),
      `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`,
      note && `<p>${esc(note)}</p>`,
      link && `<p><a href="${esc(link)}">${esc(link)}</a></p>`,
    ]
      .filter(Boolean)
      .join(""),
  };
}

async function postWebhook(event: OrderEvent, order: OrderView, url: string, secret: string): Promise<void> {
  const body = JSON.stringify({ event, order, sent_at: new Date().toISOString() });
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-zerocart-event": event,
      "x-zerocart-timestamp": String(Math.floor(Date.now() / 1000)),
      "x-zerocart-signature": `sha256=${await hmacHex(secret, body)}`,
    },
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`webhook responded ${res.status}`);
}

async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

import { Hono } from "hono";
import type { AppEnv, Env } from "../../env";
import { getSetting } from "../../lib/settings";
import { availability, type Component, componentsOf, decrementStock, type Part, shortVariants } from "../catalog/stock";
import { renderInstructions, type ManualMethod } from "../payments/manual";
import { invoiceHtml, PAGE_HEADERS } from "../invoices/html";
import type { InvoiceRow } from "../invoices/issue";
import { emitOrderEvent } from "../rules/emit";
import { cancelOrders } from "../orders/cancel";
import { createStripeSession, STRIPE_EXPIRY_MS, STRIPE_METHOD, stripeCountries } from "../payments/stripe-checkout";
import { nextOpening } from "../rules/hours";
import { loadStripe, stripeReady } from "../payments/stripe-settings";
import { DEFAULT_OPTIONS, selectShippingRate, shippingCents, type CheckoutOptions, type ShippingRate } from "./settings";
import { array, bool, fail, int, onInvalid, text } from "./validate";

const MAX_BODY_BYTES = 16 * 1024;
const MAX_LINES = 20;
const MAX_QTY = 99;

type Hours = { open: string; close: string; tz: string };
type Product = { id: number; price_cents: number; stock: number | null; options: string; name: string; kind: string; status: string; vat_rate_bp: number; min_age: number | null };

const checkout = new Hono<AppEnv>();
checkout.onError(onInvalid);

checkout.get("/config", async (c) => {
  const db = c.env.DB;
  const [methods, rates, options, stripe] = await Promise.all([
    getSetting<ManualMethod[]>(db, "payments.manual", []),
    getSetting<ShippingRate[]>(db, "shipping.rates", []),
    getSetting<CheckoutOptions>(db, "checkout.options", DEFAULT_OPTIONS),
    loadStripe(db),
  ]);
  return c.json({
    methods: [
      ...(stripeReady(stripe) ? [{ id: STRIPE_METHOD.id, name: STRIPE_METHOD.name, surcharge_cents: 0 }] : []),
      ...methods.filter((m) => m.enabled).map(({ id, name, surcharge_cents }) => ({ id, name, surcharge_cents })),
    ],
    shipping_rates: rates,
    terms_page_slug: options.terms_page_slug,
    turnstile_site_key: c.env.TURNSTILE_SITE_KEY ?? null,
  });
});

checkout.get("/stock", async (c) => {
  const raw = c.req.query("ids") ?? "";
  const ids = raw ? raw.split(",") : [];
  if (ids.length > 50 || !ids.every((id) => /^[1-9]\d{0,11}$/.test(id))) fail("ids must be up to 50 variant ids");
  c.header("Cache-Control", "max-age=30");
  if (ids.length === 0) return c.json({});
  return c.json(Object.fromEntries(await availability(c.env.DB, ids.map(Number))));
});

function parseOrder(input: unknown) {
  const o = (input ?? {}) as Record<string, unknown>;
  const lines = new Map<number, number>();
  for (const item of array(o.items, MAX_LINES, "items")) {
    const { variantId, qty } = (item ?? {}) as Record<string, unknown>;
    const id = int(variantId, 1, 2147483647, "variantId");
    const sum = (lines.get(id) ?? 0) + int(qty, 1, MAX_QTY, "qty");
    if (sum > MAX_QTY) fail(`qty must be at most ${MAX_QTY} per line`);
    lines.set(id, sum);
  }
  if (lines.size === 0) fail("items must not be empty");

  const c = (o.customer ?? {}) as Record<string, unknown>;
  const a = (o.address ?? {}) as Record<string, unknown>;
  const email = text(c.email, 3, 254, "email");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("email is not valid");
  const address = {
    line1: text(a.line1, 1, 200, "line1"),
    line2: a.line2 == null ? "" : text(a.line2, 0, 200, "line2"),
    city: text(a.city, 1, 100, "city"),
    postal_code: text(a.postal_code, 1, 20, "postal_code"),
    province: a.province == null ? "" : text(a.province, 0, 100, "province"),
    country: text(a.country, 2, 2, "country"),
  };
  if (!/^[A-Z]{2}$/.test(address.country)) fail("country must be an ISO 3166-1 alpha-2 code");
  if (o.accept_terms !== true) fail("accept_terms must be true");

  return {
    lines,
    customer: { name: text(c.name, 1, 200, "name"), email, phone: c.phone == null ? "" : text(c.phone, 0, 40, "phone") },
    address,
    methodId: text(o.method_id, 1, 40, "method_id"),
    rateId: text(o.shipping_rate_id, 1, 40, "shipping_rate_id"),
    ageConfirmed: o.age_confirmed === undefined ? false : bool(o.age_confirmed, "age_confirmed"),
    turnstileToken: o.turnstile_token == null ? undefined : text(o.turnstile_token, 1, 2048, "turnstile_token"),
  };
}

async function turnstileOk(env: Env, token: string | undefined, ip: string | undefined): Promise<boolean> {
  if (!env.TURNSTILE_SECRET) return true; // reachable only with ZC_INSECURE_SKIP_TURNSTILE=1
  if (!token) return false;
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ip }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  if (!res?.ok) return false;
  const verdict = (await res.json().catch(() => null)) as { success?: boolean } | null;
  return verdict?.success === true;
}

function isAfterHours(hours: Hours | null): boolean {
  if (!hours) return false;
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: hours.tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
  return time < hours.open || time >= hours.close;
}

// A bundle line keeps its components so cancelling can give back exactly what the order took.
function snapshot(l: { p: Product; components: Component[] }): string {
  if (l.p.kind !== "bundle") return l.p.options;
  const components = l.components.map((c) => ({ variant_id: c.id, name: [c.name, ...Object.values(JSON.parse(c.options) as Record<string, string>)].join(" "), qty: c.qty }));
  return JSON.stringify({ ...JSON.parse(l.p.options), components });
}

const publicToken = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const money = (cents: number, currency: string) => `${(cents / 100).toFixed(2)} ${currency}`;

checkout.post("/", async (c) => {
  if (!c.env.TURNSTILE_SECRET && c.env.ZC_INSECURE_SKIP_TURNSTILE !== "1") return c.json({ error: "turnstile_not_configured" }, 503);
  if (Number(c.req.header("content-length") ?? 0) > MAX_BODY_BYTES) return c.json({ error: "payload_too_large" }, 413);
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength > MAX_BODY_BYTES) return c.json({ error: "payload_too_large" }, 413);
  const input = parseOrder(JSON.parse(new TextDecoder().decode(bytes)));

  if (!(await turnstileOk(c.env, input.turnstileToken, c.req.header("cf-connecting-ip")))) return c.json({ error: "turnstile_failed" }, 403);

  const db = c.env.DB;
  const [methods, rates, options, hours, store, stripe] = await Promise.all([
    getSetting<ManualMethod[]>(db, "payments.manual", []),
    getSetting<ShippingRate[]>(db, "shipping.rates", []),
    getSetting<CheckoutOptions>(db, "checkout.options", DEFAULT_OPTIONS),
    getSetting<Hours | null>(db, "hours", null),
    getSetting<{ currency?: string }>(db, "store", {}),
    loadStripe(db),
  ]);
  const useStripe = input.methodId === "stripe" && stripeReady(stripe);
  const method = useStripe ? STRIPE_METHOD : methods.find((m) => m.id === input.methodId && m.enabled);
  if (!method) fail("unknown payment method");

  const ids = [...input.lines.keys()];
  const { results } = await db
    .prepare(
      `SELECT v.id, v.price_cents, v.stock, v.options, p.name, p.kind, p.status, p.vat_rate_bp, p.min_age
       FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id IN (${ids.map(() => "?").join(",")})`,
    )
    .bind(...ids)
    .all<Product>();
  const byId = new Map(results.map((p) => [p.id, p]));
  const parts = await componentsOf(db, ids.filter((id) => byId.get(id)?.kind === "bundle"));
  const missing = ids.filter((id) => {
    const p = byId.get(id);
    if (!p || p.status !== "active") return true;
    if (p.kind === "simple") return false;
    const components = parts.get(id) ?? [];
    return p.kind !== "bundle" || components.length === 0 || components.some((c) => c.status !== "active" || c.kind !== "simple");
  });
  if (missing.length) return c.json({ error: "unavailable", variant_ids: missing }, 409);

  const lines = ids.map((id) => ({ id, qty: input.lines.get(id)!, p: byId.get(id)!, components: parts.get(id) ?? [] }));
  if (lines.some((l) => l.p.min_age !== null) && !input.ageConfirmed) fail("age_confirmation_required");
  const subtotal = lines.reduce((sum, l) => sum + l.p.price_cents * l.qty, 0);
  const rate = selectShippingRate(rates, input.rateId, input.address.country, subtotal);
  if (!rate) fail("shipping rate not available for this address or order");
  if (useStripe && stripeCountries(stripe.allowed_countries, rate).length === 0) fail("no country available for card payment with this rate");
  const afterHours = isAfterHours(hours);
  // Outside the handling hours a card order is authorized now and captured when the shop opens.
  const captureAt = useStripe && afterHours && hours ? nextOpening(new Date(), hours) : null;
  const shipping = shippingCents(rate, subtotal);
  const total = subtotal + shipping + method.surcharge_cents;
  const currency = store.currency ?? "EUR";
  const token = publicToken();

  const orderStmt = db
    .prepare(
      `INSERT INTO orders (number, status, payment_method, stock_reserved, customer_name, email, phone, shipping, expires_at,
         subtotal_cents, shipping_cents, surcharge_cents, total_cents, currency, after_hours, capture_at, public_token, created_at)
       VALUES ((SELECT 'Z-' || printf('%06d', COALESCE(MAX(CAST(SUBSTR(number, 3) AS INTEGER)), 0) + 1) FROM orders),
         ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      useStripe ? "pending" : "awaiting_payment", method.id, input.customer.name, input.customer.email, input.customer.phone, JSON.stringify(input.address),
      Date.now() + (useStripe ? STRIPE_EXPIRY_MS : options.expiry_days * 864e5), subtotal, shipping, method.surcharge_cents, total, currency,
      Number(afterHours), captureAt, token, Date.now(),
    );
  const need = lines.flatMap((l): Part[] => [{ id: l.id, qty: l.qty }, ...l.components.map((c) => ({ id: c.id, qty: c.qty * l.qty }))]);
  const reserve = decrementStock(db, need);
  const itemStmts = lines.map((l) =>
    db
      .prepare(
        `INSERT INTO order_items (order_id, variant_id, name, options, unit_price_cents, vat_rate_bp, quantity)
         VALUES ((SELECT id FROM orders WHERE public_token = ?), ?, ?, ?, ?, ?, ?)`,
      )
      .bind(token, l.id, l.p.name, snapshot(l), l.p.price_cents, l.p.vat_rate_bp, l.qty),
  );
  let batch: D1Result<unknown>[];
  try {
    // A line that would go below zero violates variants.stock CHECK, so the whole batch (order included) rolls back.
    batch = await db.batch([
      orderStmt,
      ...itemStmts,
      reserve,
      db.prepare("SELECT number FROM orders WHERE public_token = ?").bind(token),
    ]);
  } catch (err) {
    const short = await shortVariants(db, need);
    const lacking = lines.filter((l) => short.includes(l.id) || l.components.some((c) => short.includes(c.id)));
    if (lacking.length === 0) throw err;
    return c.json({ error: "out_of_stock", variant_ids: lacking.map((l) => l.id) }, 409);
  }

  const orderId = batch[0].meta.last_row_id;
  const number = (batch.at(-1)!.results[0] as { number: string }).number;
  if (useStripe) {
    const session = await createStripeSession(c.env, {
      stripe,
      origin: new URL(c.req.url).origin,
      orderId,
      number,
      token,
      currency,
      email: input.customer.email,
      lines: lines.map((l) => ({ name: l.p.name, options: l.p.options, unit: l.p.price_cents, qty: l.qty, minAge: l.p.min_age })),
      rate,
      shippingCents: shipping,
      termsPage: options.terms_page_slug !== null,
      manualCapture: captureAt !== null,
    }).catch(async () => {
      await cancelOrders(c.env, c.executionCtx, [orderId], ["pending"]);
      return null;
    });
    if (!session) return c.json({ error: "payment_unavailable" }, 502);
    await db.prepare("UPDATE orders SET stripe_session_id = ? WHERE id = ?").bind(session.id, orderId).run();
    return c.json({ number, public_token: token, total_cents: total, redirect_url: session.url }, 201);
  }
  c.executionCtx.waitUntil(emitOrderEvent(c.env, c.executionCtx, "order.awaiting_payment", orderId).catch(() => {}));
  return c.json(
    {
      number,
      public_token: token,
      total_cents: total,
      instructions_html: renderInstructions(method.instructions_md, { number, total: money(total, currency) }),
    },
    201,
  );
});

checkout.get("/orders/:token", async (c) => {
  const token = c.req.param("token");
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return c.json({ error: "not_found" }, 404);
  const db = c.env.DB;
  const order = await db
    .prepare(
      `SELECT id, number, status, payment_method, subtotal_cents, shipping_cents, surcharge_cents, total_cents, currency, expires_at
       FROM orders WHERE public_token = ?`,
    )
    .bind(token)
    .first<{ id: number; number: string; status: string; payment_method: string; total_cents: number; currency: string; [k: string]: unknown }>();
  if (!order) return c.json({ error: "not_found" }, 404);
  const { results: items } = await db
    .prepare("SELECT name, options, unit_price_cents, quantity FROM order_items WHERE order_id = ? ORDER BY rowid")
    .bind(order.id)
    .all();
  let instructions_html: string | null = null;
  if (order.status === "awaiting_payment") {
    const method = (await getSetting<ManualMethod[]>(db, "payments.manual", [])).find((m) => m.id === order.payment_method);
    if (method) {
      instructions_html = renderInstructions(method.instructions_md, { number: order.number, total: money(order.total_cents, order.currency) });
    }
  }
  const { id: _id, payment_method: _method, ...summary } = order;
  return c.json({ ...summary, items, instructions_html });
});

checkout.get("/orders/:token/invoice", async (c) => {
  const token = c.req.param("token");
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return c.json({ error: "not_found" }, 404);
  const row = await c.env.DB
    .prepare("SELECT i.series, i.number, i.issued_at, i.data FROM invoices i JOIN orders o ON o.id = i.order_id WHERE o.public_token = ?")
    .bind(token)
    .first<InvoiceRow>();
  return row ? c.body(invoiceHtml(row), 200, PAGE_HEADERS) : c.json({ error: "not_found" }, 404);
});

export default checkout;

import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSetting } from "../../lib/settings";
import { adminCookie, call, json, ORIGIN, seedShop } from "../checkout/fixtures";
import { invoiceNumber, issueInvoice, vatBreakdown } from "./issue";

const settings = { series: "A", legal_name: "Mi Tienda SL", tax_id: "B12345678", address: "Calle Mayor 1, Madrid", footer_note: "Gracias" };
const method = { id: "transfer", name: "Transferencia", instructions_md: "Pay", surcharge_cents: 0, enabled: true };
const year = new Date().getUTCFullYear();

let cookie: string;
beforeEach(async () => {
  await seedShop();
  await setSetting(env.DB, "payments.manual", [method]);
  cookie = await adminCookie();
});

const admin = (path: string, init: RequestInit = {}) => call(path, { ...init, headers: { ...(init.headers as Record<string, string>), origin: ORIGIN, cookie } });
const row = async <T>(sql: string, ...binds: unknown[]) => env.DB.prepare(sql).bind(...binds).first<T>();
const invoiceCount = async () => (await row<{ n: number }>("SELECT COUNT(*) AS n FROM invoices"))!.n;

// Inserts an order directly. Each line is { name, price (VAT included, cents), vat (bp), qty }.
async function order(opts: {
  status?: string;
  lines?: { name: string; price: number; vat: number; qty: number }[];
  shipping?: number;
  surcharge?: number;
  customer?: string;
} = {}): Promise<number> {
  const lines = opts.lines ?? [{ name: "Tee", price: 1000, vat: 2100, qty: 1 }];
  const shipping = opts.shipping ?? 0;
  const surcharge = opts.surcharge ?? 0;
  const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
  const token = crypto.randomUUID().replaceAll("-", "");
  const id = (
    await env.DB.prepare(
      `INSERT INTO orders (number, status, payment_method, stock_reserved, customer_name, email, shipping, subtotal_cents, shipping_cents, surcharge_cents, total_cents, currency, public_token, created_at)
       VALUES (?, ?, 'transfer', 0, ?, 'ana@example.com', '{"country":"ES"}', ?, ?, ?, ?, 'EUR', ?, ?)`,
    )
      .bind(`Z-${token.slice(0, 6)}`, opts.status ?? "paid", opts.customer ?? "Ana", subtotal, shipping, surcharge, subtotal + shipping + surcharge, token, Date.now())
      .run()
  ).meta.last_row_id;
  for (const l of lines) {
    await env.DB.prepare("INSERT INTO order_items (order_id, variant_id, name, options, unit_price_cents, vat_rate_bp, quantity) VALUES (?, NULL, ?, '{}', ?, ?, ?)")
      .bind(id, l.name, l.price, l.vat, l.qty)
      .run();
  }
  return id;
}

const invoiceOf = async (orderId: number) =>
  row<{ id: number; series: string; number: number; data: string }>("SELECT id, series, number, data FROM invoices WHERE order_id = ?", orderId);

describe("invoice settings", () => {
  it("is null until configured, then stores what was saved", async () => {
    expect(await (await admin("/api/invoices/settings")).json()).toEqual({ settings: null });
    const res = await admin("/api/invoices/settings", json("PUT", settings));
    expect(res.status).toBe(200);
    expect(await (await admin("/api/invoices/settings")).json()).toEqual({ settings });
  });

  it.each([
    ["a lowercase series", { series: "a" }],
    ["a series with a dash", { series: "A-1" }],
    ["a missing legal name", { legal_name: "" }],
    ["a tax id with spaces", { tax_id: "B 123" }],
  ])("rejects %s with 400", async (_, over) => {
    expect((await admin("/api/invoices/settings", json("PUT", { ...settings, ...over }))).status).toBe(400);
    expect(await row("SELECT value FROM settings WHERE key = 'invoices'")).toBeNull();
  });

  it("requires an admin session and a matching Origin", async () => {
    expect((await call("/api/invoices/settings")).status).toBe(401);
    expect((await call("/api/invoices/settings", { method: "PUT", body: JSON.stringify(settings), headers: { cookie } })).status).toBe(403);
  });
});

describe("issuing on mark-paid", () => {
  beforeEach(async () => {
    await setSetting(env.DB, "invoices", settings);
  });

  it("issues the invoice when an awaiting order is marked paid", async () => {
    const id = await order({ status: "awaiting_payment" });
    const paid = await admin(`/api/orders/${id}/mark-paid`, { method: "POST" });
    expect(paid.status).toBe(200);
    expect(await paid.json()).toMatchObject({ ok: true, invoice: "issued" });
    const inv = await invoiceOf(id);
    expect(inv).toMatchObject({ series: "A", number: 1 });
    expect(await (await admin(`/api/invoices/order/${id}`)).json()).toMatchObject({ number: `A-${year}-00001` });
  });

  it("marks the order paid with its invoice pending when settings are missing, and issues it later", async () => {
    await env.DB.prepare("DELETE FROM settings WHERE key = 'invoices'").run();
    const id = await order({ status: "awaiting_payment" });
    const res = await admin(`/api/orders/${id}/mark-paid`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, invoice: "pending" });
    expect((await row<{ status: string }>("SELECT status FROM orders WHERE id = ?", id))!.status).toBe("paid");
    expect(await invoiceCount()).toBe(0);
    await setSetting(env.DB, "invoices", settings);
    expect((await admin(`/api/invoices/order/${id}`, { method: "POST" })).status).toBe(200);
    expect(await invoiceCount()).toBe(1);
  });

  it("leaves the order awaiting payment when its invoice cannot be recorded", async () => {
    const id = await order({ status: "awaiting_payment" });
    await env.DB.prepare("INSERT INTO invoices (series, number, order_id, issued_at, data) VALUES ('A', 99, ?, 1, '{}')").bind(id).run();
    expect((await admin(`/api/orders/${id}/mark-paid`, { method: "POST" })).status).toBe(500);
    expect(await row("SELECT status, paid_at FROM orders WHERE id = " + id)).toEqual({ status: "awaiting_payment", paid_at: null });
    expect(await invoiceCount()).toBe(1);
  });

  it("stops before any write when the invoice snapshot cannot be built", async () => {
    const id = await order({ status: "awaiting_payment" });
    await env.DB.prepare("UPDATE orders SET total_cents = 9999 WHERE id = ?").bind(id).run();
    expect((await admin(`/api/orders/${id}/mark-paid`, { method: "POST" })).status).toBe(500);
    expect((await row<{ status: string }>("SELECT status FROM orders WHERE id = ?", id))!.status).toBe("awaiting_payment");
    expect(await invoiceCount()).toBe(0);
  });
});

describe("issueInvoice", () => {
  beforeEach(async () => {
    await setSetting(env.DB, "invoices", settings);
  });

  it("numbers invoices in sequence per series", async () => {
    const [a, b] = [await order(), await order()];
    await issueInvoice(env.DB, a);
    await issueInvoice(env.DB, b);
    expect((await invoiceOf(a))!.number).toBe(1);
    expect((await invoiceOf(b))!.number).toBe(2);
  });

  it("starts again at 1 for another series and keeps each series' own sequence", async () => {
    const [a, b, c] = [await order(), await order(), await order()];
    await issueInvoice(env.DB, a);
    await setSetting(env.DB, "invoices", { ...settings, series: "R" });
    await issueInvoice(env.DB, b);
    await setSetting(env.DB, "invoices", settings);
    await issueInvoice(env.DB, c);
    expect([(await invoiceOf(a))!.series, (await invoiceOf(a))!.number]).toEqual(["A", 1]);
    expect([(await invoiceOf(b))!.series, (await invoiceOf(b))!.number]).toEqual(["R", 1]);
    expect([(await invoiceOf(c))!.series, (await invoiceOf(c))!.number]).toEqual(["A", 2]);
  });

  it("returns the existing invoice when the order is issued again, without a new row or number", async () => {
    const id = await order();
    const first = await issueInvoice(env.DB, id);
    const again = await issueInvoice(env.DB, id);
    expect(again).toEqual(first);
    expect(await invoiceCount()).toBe(1);
  });

  it("issues exactly one invoice for an order when two issues race", async () => {
    const id = await order();
    const [x, y] = await Promise.all([issueInvoice(env.DB, id), issueInvoice(env.DB, id)]);
    expect(x!.id).toBe(y!.id);
    expect(await invoiceCount()).toBe(1);
  });

  it("refuses an order that is not paid, with 409, and writes nothing", async () => {
    const id = await order({ status: "awaiting_payment" });
    const res = await admin(`/api/invoices/order/${id}`, { method: "POST" });
    expect(res.status).toBe(409);
    expect(await invoiceCount()).toBe(0);
  });

  it("snapshots the issuer, lines, VAT, totals and payment method at issue time", async () => {
    const id = await order({
      lines: [{ name: "Tee", price: 1000, vat: 2100, qty: 3 }],
      shipping: 490,
      customer: "Ana <b>",
    });
    await issueInvoice(env.DB, id);
    const data = JSON.parse((await invoiceOf(id))!.data);
    expect(data).toMatchObject({
      issuer: { legal_name: "Mi Tienda SL", tax_id: "B12345678", address: "Calle Mayor 1, Madrid" },
      customer: { name: "Ana <b>" },
      payment_method: "Transferencia",
      total_cents: 3490,
      footer_note: "Gracias",
    });
    expect(data.lines).toEqual([
      { description: "Tee", components: [], qty: 3, unit_price_cents: 1000, vat_rate_bp: 2100, total_cents: 3000 },
      { description: "Gastos de envío", components: [], qty: 1, unit_price_cents: 490, vat_rate_bp: 2100, total_cents: 490 },
    ]);
    expect(data.vat).toEqual([{ rate_bp: 2100, base_cents: 2884, quota_cents: 606 }]);
  });

  it("charges shipping and surcharge at the highest VAT rate of the order", async () => {
    const id = await order({
      lines: [{ name: "Book", price: 1100, vat: 400, qty: 1 }, { name: "Tee", price: 1210, vat: 2100, qty: 1 }],
      shipping: 500,
      surcharge: 250,
    });
    await issueInvoice(env.DB, id);
    const data = JSON.parse((await invoiceOf(id))!.data);
    expect(data.lines.slice(2).map((l: { vat_rate_bp: number }) => l.vat_rate_bp)).toEqual([2100, 2100]);
    expect(data.total_cents).toBe(1100 + 1210 + 500 + 250);
  });
});

describe("vatBreakdown", () => {
  it("splits 3 × 4,00 € at 21 % into base 9,92 € and quota 2,08 €", () => {
    expect(vatBreakdown([{ vat_rate_bp: 2100, total_cents: 1200 }])).toEqual([{ rate_bp: 2100, base_cents: 992, quota_cents: 208 }]);
  });

  it("rounds half up per rate, so base plus quota equals the gross amount", () => {
    expect(vatBreakdown([{ vat_rate_bp: 400, total_cents: 13 }])).toEqual([{ rate_bp: 400, base_cents: 13, quota_cents: 0 }]);
  });

  it("gives one row per rate and each row adds up", () => {
    const rows = vatBreakdown([
      { vat_rate_bp: 2100, total_cents: 1000 },
      { vat_rate_bp: 1000, total_cents: 1000 },
      { vat_rate_bp: 2100, total_cents: 500 },
    ]);
    expect(rows).toEqual([
      { rate_bp: 2100, base_cents: 1240, quota_cents: 260 },
      { rate_bp: 1000, base_cents: 909, quota_cents: 91 },
    ]);
  });
});

describe("POST /api/invoices/order/:id", () => {
  it("issues an invoice for a paid order that has none, e.g. after a failed issue", async () => {
    await setSetting(env.DB, "invoices", settings);
    const id = await order({ status: "shipped" });
    const res = await admin(`/api/invoices/order/${id}`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(await invoiceCount()).toBe(1);
  });
});

describe("snapshot robustness and the store calendar", () => {
  beforeEach(async () => {
    await setSetting(env.DB, "invoices", settings);
  });
  afterEach(() => vi.useRealTimers());

  it("ignores options.components when it is not a list", async () => {
    const id = await order();
    await env.DB.prepare("UPDATE order_items SET options = '{\"components\":\"x\"}' WHERE order_id = ?").bind(id).run();
    expect(await issueInvoice(env.DB, id)).not.toBeNull();
    expect(JSON.parse((await invoiceOf(id))!.data).lines[0].components).toEqual([]);
  });

  it("dates the invoice in Europe/Madrid when no store timezone is set", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T23:30:00Z")); // 00:30 on the 10th in Madrid
    const id = await order();
    await issueInvoice(env.DB, id);
    expect(JSON.parse((await invoiceOf(id))!.data).date).toBe("2026-12-10");
  });

  it("uses the timezone of the opening hours setting when there is one", async () => {
    await setSetting(env.DB, "hours", { open: "08:00", close: "22:00", tz: "America/New_York" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T02:00:00Z")); // still the 9th in New York
    const id = await order();
    await issueInvoice(env.DB, id);
    expect(JSON.parse((await invoiceOf(id))!.data).date).toBe("2026-12-09");
  });

  it("numbers by the calendar year of the store timezone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-31T23:30:00Z")); // already 2027 in Madrid
    const id = await order();
    const row = (await issueInvoice(env.DB, id))!;
    expect(invoiceNumber(row.series, JSON.parse(row.data).date, row.number)).toBe("A-2027-00001");
  });
});

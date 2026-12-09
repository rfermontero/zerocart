import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { setSetting } from "../../lib/settings";
import { adminCookie, call, makeOrder, ORIGIN, seedShop } from "../checkout/fixtures";
import { invoiceHtml, PAGE_HEADERS } from "./html";
import type { InvoiceData } from "./issue";

const ISSUED = Date.UTC(2026, 11, 9);
const data: InvoiceData = {
  issuer: { legal_name: "Mi Tienda SL", tax_id: "B12345678", address: "Calle Mayor 1, Madrid" },
  date: "2026-12-09",
  currency: "EUR",
  customer: { name: '<img src=x onerror="alert(1)">' },
  payment_method: "Transferencia",
  lines: [{ description: "Tee", components: [], qty: 3, unit_price_cents: 400, vat_rate_bp: 2100, total_cents: 1200 }],
  vat: [{ rate_bp: 2100, base_cents: 992, quota_cents: 208 }],
  total_cents: 1200,
  footer_note: "Gracias por tu compra",
};
const invoice = { series: "A", number: 1, issued_at: ISSUED, data: JSON.stringify(data) };

describe("invoiceHtml", () => {
  it("renders the simplified invoice in Spanish with its number, lines, VAT breakdown and total", () => {
    const html = invoiceHtml(invoice);
    expect(html).toContain("Factura simplificada");
    expect(html).toContain("A-2026-00001");
    expect(html).toContain("09/12/2026");
    expect(html).toContain("Tee");
    expect(html).toContain("9,92");
    expect(html).toContain("2,08");
    expect(html).toContain("12,00");
    expect(html).toContain("Gracias por tu compra");
  });

  it("escapes every value from the snapshot", () => {
    const html = invoiceHtml(invoice);
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("contains no script and sends a CSP that allows only inline styles", () => {
    expect(invoiceHtml(invoice)).not.toContain("<script");
    expect(PAGE_HEADERS["content-security-policy"]).toBe("default-src 'none'; style-src 'unsafe-inline'");
  });
});

describe("invoice pages", () => {
  let cookie: string;
  beforeEach(async () => {
    await seedShop();
    await setSetting(env.DB, "invoices", { series: "A", legal_name: "Mi Tienda SL", tax_id: "B12345678", address: "Calle 1", footer_note: null });
    await setSetting(env.DB, "payments.manual", [{ id: "transfer", name: "Transferencia", instructions_md: "x", surcharge_cents: 0, enabled: true }]);
    cookie = await adminCookie();
  });

  it("serves the admin copy to an admin only, with the restrictive CSP", async () => {
    const id = (await env.DB.prepare("INSERT INTO invoices (series, number, order_id, issued_at, data) VALUES ('A', 1, ?, ?, ?)")
      .bind((await makeOrder({})).id, ISSUED, JSON.stringify(data))
      .run()).meta.last_row_id;
    expect((await call(`/api/invoices/${id}/html`)).status).toBe(401);
    const res = await call(`/api/invoices/${id}/html`, { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(await res.text()).toContain("A-2026-00001");
    expect((await call("/api/invoices/999/html", { headers: { cookie } })).status).toBe(404);
  });

  it("is not available publicly before the order is paid", async () => {
    const o = await makeOrder({ lines: [{ variantId: 1, qty: 1 }] });
    expect((await call(`/api/checkout/orders/${o.token}/invoice`)).status).toBe(404);
  });

  it("is available publicly once the order is paid, and only with the right token", async () => {
    const o = await makeOrder({ status: "awaiting_payment", lines: [{ variantId: 1, qty: 1 }] });
    await call(`/api/orders/${o.id}/mark-paid`, { method: "POST", headers: { origin: ORIGIN, cookie } });
    const res = await call(`/api/checkout/orders/${o.token}/invoice`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(await res.text()).toContain("Factura simplificada");
    expect((await call("/api/checkout/orders/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/invoice")).status).toBe(404);
    expect((await call("/api/checkout/orders/bad/invoice")).status).toBe(404);
  });
});

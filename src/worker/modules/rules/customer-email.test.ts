import { describe, expect, it } from "vitest";
import { DEFAULT_BRAND, resolveBrand } from "../../../shared/email-brand";
import type { OrderView } from "./actions";
import { CUSTOMER_EVENTS, defaultTemplate, parseCustomerSettings, renderCustomerEmail, templateFor } from "./customer-email";
import { RuleInputError } from "./config";

const order: OrderView = {
  id: 1,
  number: "Z-000042",
  status: "paid",
  payment_method: "bank",
  email: "ana@example.com",
  customer_name: "Ana",
  phone: null,
  shipping: null,
  tracking: "TRK123",
  after_hours: false,
  subtotal_cents: 2000,
  shipping_cents: 500,
  total_cents: 2500,
  currency: "EUR",
  public_token: "t".repeat(32),
  items: [{ name: "Vino", options: { size: "M" }, quantity: 2, unit_price_cents: 1000 }],
};

const input = (over: Partial<Parameters<typeof renderCustomerEmail>[1]> = {}) => ({
  locale: "es" as const,
  brand: resolveBrand({}, {}),
  store_name: "Bodega Ejemplo",
  logo_url: null,
  order,
  order_url: "https://shop.example.com/checkout/success?order=ttt",
  invoice_url: null,
  instructions_md: null,
  ...over,
});

const template = (body_md: string, subject = "Pedido {{ order.number }}") => ({ enabled: true, subject, body_md });

describe("parseCustomerSettings", () => {
  const valid = { locale: "es", brand: {}, events: { "order.paid": { enabled: true, subject: "Hola", body_md: "Texto" } } };

  it("accepts a valid document", () => {
    expect(parseCustomerSettings(valid).events["order.paid"]).toEqual({ enabled: true, subject: "Hola", body_md: "Texto" });
  });

  it("rejects an unknown locale, an unknown event, a bad brand token and bad template fields", () => {
    expect(() => parseCustomerSettings({ ...valid, locale: "fr" })).toThrow(RuleInputError);
    expect(() => parseCustomerSettings({ ...valid, events: { "order.needs_review": valid.events["order.paid"] } })).toThrow(RuleInputError);
    expect(() => parseCustomerSettings({ ...valid, brand: { colors: { accent: "red" } } })).toThrow(RuleInputError);
    expect(() => parseCustomerSettings({ ...valid, events: { "order.paid": { enabled: "yes", subject: "x", body_md: "x" } } })).toThrow(RuleInputError);
  });

  it("refuses a subject with a line break, a subject over 200 characters and a body over 10 KB", () => {
    const ev = (t: object) => ({ ...valid, events: { "order.paid": { enabled: true, subject: "x", body_md: "x", ...t } } });
    expect(() => parseCustomerSettings(ev({ subject: "Hola\r\nBcc: x@example.com" }))).toThrow(RuleInputError);
    expect(() => parseCustomerSettings(ev({ subject: "x".repeat(201) }))).toThrow(RuleInputError);
    expect(() => parseCustomerSettings(ev({ body_md: "x".repeat(10241) }))).toThrow(RuleInputError);
  });
});

describe("built-in defaults", () => {
  it("exist for every customer event in both locales, enabled, and differ between locales", () => {
    for (const event of CUSTOMER_EVENTS) {
      for (const locale of ["es", "en"] as const) {
        const t = defaultTemplate(locale, event);
        expect(t.enabled).toBe(true);
        expect(t.subject.length).toBeGreaterThan(0);
        expect(t.body_md.length).toBeGreaterThan(0);
      }
      expect(defaultTemplate("es", event).subject).not.toBe(defaultTemplate("en", event).subject);
    }
  });

  it("fall back for events that were never saved", () => {
    const settings = parseCustomerSettings({ locale: "en", brand: {}, events: {} });
    expect(templateFor(settings, "order.shipped")).toEqual(defaultTemplate("en", "order.shipped"));
  });
});

describe("renderCustomerEmail", () => {
  it("substitutes variables in the subject, the HTML and the text", () => {
    const out = renderCustomerEmail(template("Hola {{ customer.name }}, total **{{ order.total }}** de {{ store.name }}."), input());
    expect(out.subject).toBe("Pedido Z-000042");
    expect(out.text).toContain("Hola Ana, total 25.00 EUR de Bodega Ejemplo.");
    expect(out.html).toContain("Hola Ana, total <strong>25.00 EUR</strong> de Bodega Ejemplo.");
  });

  it("escapes customer and product names, so no markup reaches the HTML", () => {
    const hostile = { ...order, customer_name: "<img src=x onerror=alert(1)>", items: [{ ...order.items[0], name: "<script>x()</script>" }] };
    const out = renderCustomerEmail(template("Hola {{ customer.name }}\n\n{{ order.items }}"), input({ order: hostile }));
    expect(out.html).not.toMatch(/<img|<script/);
    expect(out.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(out.html).toContain("&lt;script&gt;x()&lt;/script&gt;");
  });

  it("keeps the subject on one line even when a value carries a line break", () => {
    const out = renderCustomerEmail(template("x", "Hola {{ customer.name }}"), input({ order: { ...order, customer_name: "Ana\r\nBcc: spy@example.com" } }));
    expect(out.subject).not.toMatch(/[\r\n]/);
    expect(out.subject).toBe("Hola Ana Bcc: spy@example.com");
  });

  it("renders items as a table in HTML and as lines in text", () => {
    const out = renderCustomerEmail(template("{{ order.items }}"), input());
    expect(out.html).toContain("<table");
    expect(out.html).toContain("Vino");
    expect(out.html).toContain("size: M");
    expect(out.text).toContain("2 × Vino (size: M) — 20.00 EUR");
  });

  it("renders manual instructions only when the method is manual, and drops the line otherwise", () => {
    const manual = renderCustomerEmail(template("Paga así:\n\n{{ order.instructions }}"), input({ instructions_md: "IBAN **ES00** ref {{ order.number }}" }));
    expect(manual.html).toContain("<strong>ES00</strong> ref Z-000042");
    expect(manual.text).toContain("IBAN ES00 ref Z-000042");
    const none = renderCustomerEmail(template("Hola\n{{ order.instructions }}\nAdiós"), input());
    expect(none.text).toBe("Hola\nAdiós");
    expect(none.html).not.toContain("{{");
  });

  it("links the invoice only when one was issued", () => {
    const body = "Factura: {{ order.invoice_url }}\nFin";
    expect(renderCustomerEmail(template(body), input()).text).toBe("Fin");
    const issued = renderCustomerEmail(template(body), input({ invoice_url: "https://shop.example.com/api/checkout/orders/t/invoice" }));
    expect(issued.text).toContain("Factura: https://shop.example.com/api/checkout/orders/t/invoice");
  });

  it("builds an inline-styled table layout with the brand tokens and no scripts", () => {
    const brand = resolveBrand({}, { colors: { accent: "#c9a227", accent_text: "#101010" }, fonts: { heading: "'Cormorant Garamond', Georgia, serif" }, radius: 12, footer_md: "Legal **line**" });
    const out = renderCustomerEmail(template("Hola"), input({ brand, logo_url: "https://shop.example.com/logo.png" }));
    expect(out.html).toContain('role="presentation"');
    expect(out.html).toContain("max-width:600px");
    expect(out.html).toContain("border-radius:12px");
    expect(out.html).toContain("#c9a227");
    expect(out.html).toContain("'Cormorant Garamond', Georgia, serif");
    expect(out.html).toContain('src="https://shop.example.com/logo.png"');
    expect(out.html).toContain("Legal <strong>line</strong>");
    expect(out.html).not.toMatch(/<script|<style/);
  });

  it("omits the logo when there is none", () => {
    expect(renderCustomerEmail(template("Hola"), input({ logo_url: null })).html).not.toContain("<img");
    expect(DEFAULT_BRAND.logo_url).toBeNull();
  });

  it("uses the locale for the call to action", () => {
    expect(renderCustomerEmail(template("x"), input({ locale: "en" })).html).toContain("View my order");
    expect(renderCustomerEmail(template("x"), input()).html).toContain("Ver mi pedido");
  });
});

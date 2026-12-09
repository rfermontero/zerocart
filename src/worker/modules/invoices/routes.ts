import { Hono } from "hono";
import type { AppEnv } from "../../env";
import { requireAdmin } from "../../lib/require-admin";
import { setSetting } from "../../lib/settings";
import { isObject } from "../catalog/validate";
import { fail, onInvalid, text } from "../checkout/validate";
import { invoiceHtml, PAGE_HEADERS } from "./html";
import { InvoiceError, type InvoiceData, type InvoiceRow, type InvoiceSettings, invoiceNumber, invoiceSettings, issueInvoice } from "./issue";

const invoices = new Hono<AppEnv>();
invoices.use("*", requireAdmin);
invoices.onError((err, c) => (err instanceof InvoiceError ? c.json({ error: err.message }, 409) : onInvalid(err, c)));

function parseSettings(input: unknown): InvoiceSettings {
  if (!isObject(input)) fail("body must be an object");
  const series = text(input.series, 1, 8, "series");
  if (!/^[A-Z0-9]+$/.test(series)) fail("series must be uppercase letters and digits");
  const taxId = text(input.tax_id, 5, 20, "tax_id");
  if (!/^[A-Za-z0-9]+$/.test(taxId)) fail("tax_id must be letters and digits");
  return {
    series,
    legal_name: text(input.legal_name, 1, 200, "legal_name"),
    tax_id: taxId,
    address: text(input.address, 1, 300, "address"),
    footer_note: input.footer_note == null ? null : text(input.footer_note, 0, 500, "footer_note") || null,
  };
}

const summary = (row: InvoiceRow) => ({
  id: row.id,
  number: invoiceNumber(row.series, (JSON.parse(row.data) as InvoiceData).date, row.number),
  issued_at: row.issued_at,
});

invoices.get("/settings", async (c) => c.json({ settings: await invoiceSettings(c.env.DB) }));

invoices.put("/settings", async (c) => {
  const settings = parseSettings(await c.req.json<unknown>());
  await setSetting(c.env.DB, "invoices", settings);
  return c.json({ settings });
});

invoices.get("/order/:orderId{[0-9]+}", async (c) => {
  const row = await c.env.DB
    .prepare("SELECT id, series, number, issued_at, data FROM invoices WHERE order_id = ?")
    .bind(Number(c.req.param("orderId")))
    .first<InvoiceRow>();
  return row ? c.json(summary(row)) : c.json({ error: "not_found" }, 404);
});

invoices.post("/order/:orderId{[0-9]+}", async (c) => {
  const row = await issueInvoice(c.env.DB, Number(c.req.param("orderId")));
  return row ? c.json(summary(row)) : c.json({ error: "not_found" }, 404);
});

invoices.get("/:id{[0-9]+}/html", async (c) => {
  const row = await c.env.DB
    .prepare("SELECT series, number, issued_at, data FROM invoices WHERE id = ?")
    .bind(Number(c.req.param("id")))
    .first<InvoiceRow>();
  return row ? c.body(invoiceHtml(row), 200, PAGE_HEADERS) : c.json({ error: "not_found" }, 404);
});

export default invoices;

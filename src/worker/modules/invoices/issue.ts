import { getSetting } from "../../lib/settings";
import type { ManualMethod } from "../payments/manual";

export class InvoiceError extends Error {}

export type InvoiceSettings = { series: string; legal_name: string; tax_id: string; address: string; footer_note: string | null };

export type InvoiceRow = { id: number; series: string; number: number; issued_at: number; data: string };

type Line = { description: string; components: { name: string; qty: number }[]; qty: number; unit_price_cents: number; vat_rate_bp: number; total_cents: number };

export type InvoiceData = {
  issuer: { legal_name: string; tax_id: string; address: string };
  date: string;
  currency: string;
  customer: { name: string };
  payment_method: string;
  lines: Line[];
  vat: { rate_bp: number; base_cents: number; quota_cents: number }[];
  total_cents: number;
  footer_note: string | null;
};

export const invoiceSettings = (db: D1Database) => getSetting<InvoiceSettings | null>(db, "invoices", null);

// The year comes from the snapshot's date (store calendar), so the number never depends on the server clock.
export const invoiceNumber = (series: string, date: string, n: number) => `${series}-${date.slice(0, 4)}-${String(n).padStart(5, "0")}`;

// Prices include VAT, so each rate's gross is split into base and quota with the base rounded half up.
// Base plus quota always equals the gross of that rate.
export function vatBreakdown(lines: { vat_rate_bp: number; total_cents: number }[]): InvoiceData["vat"] {
  const gross = new Map<number, number>();
  for (const l of lines) gross.set(l.vat_rate_bp, (gross.get(l.vat_rate_bp) ?? 0) + l.total_cents);
  return [...gross].map(([rate_bp, total]) => {
    const divisor = 10000 + rate_bp;
    const base_cents = Math.floor((total * 20000 + divisor) / (2 * divisor));
    return { rate_bp, base_cents, quota_cents: total - base_cents };
  });
}

const invoiceOf = (db: D1Database, orderId: number) =>
  db.prepare("SELECT id, series, number, issued_at, data FROM invoices WHERE order_id = ?").bind(orderId).first<InvoiceRow>();

// Statements that record an order's invoice. The INSERT runs only while the order is paid at `paidAt`, so a caller
// batches it with its own status change and both commit or neither does. The snapshot is built before any write.
export async function invoiceStatements(db: D1Database, orderId: number, paidAt: number | null): Promise<D1PreparedStatement[]> {
  const settings = await invoiceSettings(db);
  if (!settings) throw new InvoiceError("invoice settings are not configured");
  const order = await db
    .prepare("SELECT customer_name, payment_method, shipping_cents, surcharge_cents, total_cents, currency FROM orders WHERE id = ?")
    .bind(orderId)
    .first<{ customer_name: string; payment_method: string; shipping_cents: number; surcharge_cents: number; total_cents: number; currency: string }>();
  if (!order) return [];

  const { results: items } = await db
    .prepare("SELECT name, options, unit_price_cents, vat_rate_bp, quantity FROM order_items WHERE order_id = ? ORDER BY rowid")
    .bind(orderId)
    .all<{ name: string; options: string; unit_price_cents: number; vat_rate_bp: number; quantity: number }>();
  const lines: Line[] = items.map((i) => {
    const components = JSON.parse(i.options).components;
    return {
      description: i.name,
      components: Array.isArray(components) ? (components as { name: string; qty: number }[]).map((c) => ({ name: c.name, qty: c.qty })) : [],
      qty: i.quantity,
      unit_price_cents: i.unit_price_cents,
      vat_rate_bp: i.vat_rate_bp,
      total_cents: i.unit_price_cents * i.quantity,
    };
  });
  // Shipping and the payment surcharge are taxed at the highest rate of the order (a stated assumption, see DESIGN).
  const top = Math.max(...items.map((i) => i.vat_rate_bp));
  const extras = [
    { description: "Gastos de envío", cents: order.shipping_cents },
    { description: "Recargo por forma de pago", cents: order.surcharge_cents },
  ];
  for (const x of extras) {
    if (x.cents > 0) lines.push({ description: x.description, components: [], qty: 1, unit_price_cents: x.cents, vat_rate_bp: top, total_cents: x.cents });
  }
  const total = lines.reduce((sum, l) => sum + l.total_cents, 0);
  if (total !== order.total_cents) throw new Error(`order ${orderId} lines add up to ${total}, not ${order.total_cents}`);

  const issuedAt = Date.now();
  const methods = await getSetting<ManualMethod[]>(db, "payments.manual", []);
  const timezone = (await getSetting<{ tz?: string } | null>(db, "hours", null))?.tz ?? "Europe/Madrid";
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(issuedAt));
  const data: InvoiceData = {
    issuer: { legal_name: settings.legal_name, tax_id: settings.tax_id, address: settings.address },
    date,
    currency: order.currency,
    customer: { name: order.customer_name },
    payment_method: methods.find((m) => m.id === order.payment_method)?.name ?? order.payment_method,
    lines,
    vat: vatBreakdown(lines),
    total_cents: total,
    footer_note: settings.footer_note,
  };
  // The number is computed inside the INSERT, so it always follows the highest number of its series.
  return [
    db
      .prepare(
        `INSERT INTO invoices (series, number, order_id, issued_at, data)
         SELECT ?, COALESCE((SELECT MAX(number) FROM invoices WHERE series = ?), 0) + 1, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND status IN ('paid', 'shipped') AND paid_at IS ?)`,
      )
      .bind(settings.series, settings.series, orderId, issuedAt, JSON.stringify(data), orderId, paidAt),
  ];
}

// Idempotent per order. Returns null when the order does not exist.
export async function issueInvoice(db: D1Database, orderId: number): Promise<InvoiceRow | null> {
  const existing = await invoiceOf(db, orderId);
  if (existing) return existing;
  const order = await db.prepare("SELECT status, paid_at FROM orders WHERE id = ?").bind(orderId).first<{ status: string; paid_at: number | null }>();
  if (!order) return null;
  if (!["paid", "shipped"].includes(order.status)) throw new InvoiceError("only paid orders can be invoiced");
  try {
    await db.batch(await invoiceStatements(db, orderId, order.paid_at));
  } catch (err) {
    // A concurrent issue for the same order wins on UNIQUE(order_id); anything else gets one retry.
    if (!(await invoiceOf(db, orderId))) await db.batch(await invoiceStatements(db, orderId, order.paid_at));
  }
  return invoiceOf(db, orderId);
}

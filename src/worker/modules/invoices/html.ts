import { escapeHtml } from "../payments/manual";
import { type InvoiceData, invoiceNumber } from "./issue";

// The page runs no script: a snapshot value can never execute, even if it reached the template unescaped.
export const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
};

const STYLE =
  "body{font-family:system-ui,sans-serif;max-width:48rem;margin:2rem auto;color:#111}table{width:100%;border-collapse:collapse;margin:1rem 0}th,td{padding:.4rem;border-bottom:1px solid #ddd;text-align:left;vertical-align:top}.n{text-align:right}small{color:#555}@media print{body{margin:0}}";

const money = (cents: number, currency: string) => new Intl.NumberFormat("es-ES", { style: "currency", currency }).format(cents / 100);
const rate = (bp: number) => `${String(bp / 100).replace(".", ",")} %`;
const date = (iso: string) => iso.split("-").reverse().join("/");

export function invoiceHtml(row: { series: string; number: number; issued_at: number; data: string }): string {
  const d = JSON.parse(row.data) as InvoiceData;
  const e = escapeHtml;
  const number = invoiceNumber(row.series, row.issued_at, row.number);
  const lines = d.lines
    .map((l) => {
      const components = l.components.length ? `<br><small>${l.components.map((c) => `${c.qty} × ${e(c.name)}`).join(", ")}</small>` : "";
      return `<tr><td>${e(l.description)}${components}</td><td class="n">${l.qty}</td><td class="n">${money(l.unit_price_cents, d.currency)}</td><td class="n">${rate(l.vat_rate_bp)}</td><td class="n">${money(l.total_cents, d.currency)}</td></tr>`;
    })
    .join("");
  const vat = d.vat
    .map((v) => `<tr><td>${rate(v.rate_bp)}</td><td class="n">${money(v.base_cents, d.currency)}</td><td class="n">${money(v.quota_cents, d.currency)}</td></tr>`)
    .join("");
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(number)}</title><style>${STYLE}</style></head>
<body>
<h1>Factura simplificada</h1>
<p>Nº ${e(number)} · Fecha ${date(d.date)}</p>
<p><strong>${e(d.issuer.legal_name)}</strong><br>NIF/CIF ${e(d.issuer.tax_id)}<br>${e(d.issuer.address)}</p>
<p>Cliente: ${e(d.customer.name)}<br>Forma de pago: ${e(d.payment_method)}</p>
<table><thead><tr><th>Descripción</th><th class="n">Cant.</th><th class="n">Precio (IVA incl.)</th><th class="n">IVA</th><th class="n">Importe</th></tr></thead><tbody>${lines}</tbody></table>
<table><thead><tr><th>Tipo IVA</th><th class="n">Base imponible</th><th class="n">Cuota IVA</th></tr></thead><tbody>${vat}</tbody></table>
<p><strong>Total (IVA incluido): ${money(d.total_cents, d.currency)}</strong></p>
${d.footer_note ? `<footer><p>${e(d.footer_note)}</p></footer>` : ""}
</body></html>`;
}

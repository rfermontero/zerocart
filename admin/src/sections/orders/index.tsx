import { useEffect, useState } from "preact/hooks";
import { api } from "../../api";
import { t } from "../../i18n";
import { Loading } from "../../shell";

const STATUSES = ["awaiting_payment", "awaiting_capture", "paid", "shipped", "cancelled", "refunded", "needs_review", "pending"];

type Row = { id: number; number: string; status: string; payment_method: string; customer_name: string; total_cents: number; currency: string; after_hours: number; capture_at: number | null; created_at: number };
type Invoice = { id: number; number: string; issued_at: number };
type Detail = {
  order: Record<string, any> & { shipping: Record<string, string> | null };
  items: { name: string; options: string; unit_price_cents: number; quantity: number }[];
};

const money = (cents: number, currency: string) => `${(cents / 100).toFixed(2)} ${currency}`;

const TONE: Record<string, string> = {
  paid: "tone-success",
  shipped: "tone-success",
  awaiting_payment: "tone-warning",
  awaiting_capture: "tone-warning",
  pending: "tone-warning",
  needs_review: "tone-warning",
  cancelled: "tone-danger",
  refunded: "tone-danger",
};
const badge = (status: string) => `badge ${TONE[status] ?? ""}`;

export default function Section() {
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [list, setList] = useState<{ orders: Row[]; total: number } | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [tracking, setTracking] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [tz, setTz] = useState("UTC");
  const limit = 20;
  const when = (ms: number) =>
    new Intl.DateTimeFormat(navigator.language, { timeZone: tz, dateStyle: "short", timeStyle: "short" }).format(new Date(ms));

  const load = () =>
    api<{ orders: Row[]; total: number }>(`/api/orders?page=${page}&limit=${limit}${status ? `&status=${status}` : ""}`)
      .then(setList)
      .catch((e) => setError(String(e)));

  const open = (id: number) => {
    setCopied(false);
    setInvoice(null);
    api<Detail>(`/api/orders/${id}`).then(setDetail).catch((e) => setError(String(e)));
    api<Invoice>(`/api/invoices/order/${id}`).then(setInvoice, () => setInvoice(null));
  };

  const act = (path: string, body?: unknown) =>
    api(`/api/orders/${detail!.order.id}/${path}`, { method: "POST", body: body ? JSON.stringify(body) : undefined })
      .then(() => {
        setError("");
        open(detail!.order.id);
        load();
      })
      .catch((e) => setError(String(e)));

  useEffect(() => {
    load();
  }, [status, page]);

  // The capture time is shown in the store's timezone, not the browser's.
  useEffect(() => {
    api<{ hours: { tz?: string } | null }>("/api/pages/store")
      .then((r) => {
        if (r.hours?.tz) setTz(r.hours.tz);
      })
      .catch(() => {});
  }, []);

  const message = (o: Detail["order"]) =>
    `${t("orders.mail.hello")} ${o.customer_name},\n\n${t("orders.mail.body")} ${o.number}: ${money(o.total_cents, o.currency)}.\n`;

  return (
    <div>
      <div class="toolbar">
        <label>
          {t("orders.filter")}
          <select value={status} onChange={(e) => { setStatus((e.target as HTMLSelectElement).value); setPage(1); }}>
            <option value="">{t("orders.all")}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>{t(`orders.status.${s}`)}</option>
            ))}
          </select>
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      {!list && !error && <Loading />}
      {list && list.orders.length === 0 && <p class="empty">{t("orders.empty")}</p>}
      {list && list.orders.length > 0 && (
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>{t("orders.number")}</th><th>{t("orders.customer")}</th><th>{t("orders.status")}</th><th class="num">{t("orders.total")}</th></tr>
            </thead>
            <tbody>
              {list.orders.map((o) => (
                <tr key={o.id}>
                  <td>
                    <span class="inline-cell">
                      <button type="button" class="link-button" onClick={() => open(o.id)}>{o.number}</button>
                      {o.after_hours ? <span class="badge tone-warning">{t("orders.afterHours")}</span> : null}
                    </span>
                  </td>
                  <td>{o.customer_name}</td>
                  <td>
                    <span class={badge(o.status)}>{t(`orders.status.${o.status}`)}</span>
                    {o.status === "awaiting_capture" && o.capture_at ? <span> {t("orders.capture.at")} {when(o.capture_at)}</span> : null}
                  </td>
                  <td class="num">{money(o.total_cents, o.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list && (
        <p>
          <button disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("orders.prev")}</button>{" "}
          {page} / {Math.max(1, Math.ceil(list.total / limit))}{" "}
          <button disabled={page * limit >= list.total} onClick={() => setPage(page + 1)}>{t("orders.next")}</button>
        </p>
      )}
      {detail && (
        <section class="card">
          <h2>{detail.order.number} <span class={badge(detail.order.status)}>{t(`orders.status.${detail.order.status}`)}</span></h2>
          <p>{detail.order.customer_name} · {detail.order.email} · {detail.order.phone}</p>
          <p>
            {detail.order.shipping && [detail.order.shipping.line1, detail.order.shipping.line2, detail.order.shipping.postal_code, detail.order.shipping.city, detail.order.shipping.country].filter(Boolean).join(", ")}
          </p>
          <ul>
            {detail.items.map((i, n) => (
              <li key={n}>{i.quantity} × {i.name} {i.options !== "{}" ? i.options : ""} — {money(i.unit_price_cents, detail.order.currency)}</li>
            ))}
          </ul>
          <p>
            {t("orders.total")}: {money(detail.order.total_cents, detail.order.currency)} ({t("orders.shipping")} {money(detail.order.shipping_cents, detail.order.currency)}, {t("orders.surcharge")} {money(detail.order.surcharge_cents, detail.order.currency)})
          </p>
          {detail.order.status === "awaiting_capture" && (
            <p>
              {detail.order.capture_at ? <>{t("orders.capture.at")} {when(detail.order.capture_at)} </> : null}
              <button class="btn-primary" onClick={() => act("capture-now")}>{t("orders.capture.now")}</button>
            </p>
          )}
          {detail.order.tracking && <p>{t("orders.tracking")}: {detail.order.tracking}</p>}
          {detail.order.payment_method === "stripe" && detail.order.stripe_payment_intent && <p>{t("orders.stripe.payment")}: {detail.order.stripe_payment_intent}</p>}
          {detail.order.payment_method === "stripe" && ["paid", "shipped", "needs_review"].includes(detail.order.status) && (
            <p><button class="btn-danger" onClick={() => confirm(t("orders.stripe.confirmRefund")) && act("refund")}>{t("orders.stripe.refund")}</button></p>
          )}
          {invoice ? (
            <p><a href={`/api/invoices/${invoice.id}/html`} target="_blank" rel="noopener">{t("orders.invoice.view")} {invoice.number}</a></p>
          ) : (
            ["paid", "shipped"].includes(detail.order.status) && (
              <p>
                <button
                  onClick={() =>
                    api(`/api/invoices/order/${detail.order.id}`, { method: "POST" })
                      .then(() => open(detail.order.id))
                      .catch((e) => setError(String(e)))
                  }
                >
                  {t("orders.invoice.issue")}
                </button>
              </p>
            )
          )}
          <p>
            {detail.order.status === "awaiting_payment" && <button class="btn-primary" onClick={() => act("mark-paid")}>{t("orders.markPaid")}</button>}
            {detail.order.status === "paid" && (
              <>
                <input aria-label={t("orders.trackingPlaceholder")} placeholder={t("orders.trackingPlaceholder")} value={tracking} onInput={(e) => setTracking((e.target as HTMLInputElement).value)} />{" "}
                <button class="btn-primary" onClick={() => act("mark-shipped", { tracking: tracking || undefined })}>{t("orders.markShipped")}</button>
              </>
            )}{" "}
            {["awaiting_payment", "paid"].includes(detail.order.status) && (
              <button class="btn-danger" onClick={() => confirm(t("orders.confirmCancel")) && act("cancel")}>{t("orders.cancel")}</button>
            )}
          </p>
          <p>
            <button
              onClick={() => {
                navigator.clipboard.writeText(`To: ${detail.order.email}\nSubject: ${detail.order.number}\n\n${message(detail.order)}`);
                setCopied(true);
              }}
            >
              {t("orders.copyEmail")}
            </button>{" "}
            {copied && <span>{t("orders.copied")}</span>}
          </p>
        </section>
      )}
    </div>
  );
}

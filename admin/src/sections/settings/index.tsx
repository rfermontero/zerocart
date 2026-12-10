import { useEffect, useState } from "preact/hooks";
import { api } from "../../api";
import { t } from "../../i18n";
import StoreSettings from "./store";

type Admin = { email: string; created_at: number };
type InvoiceSettings = { series: string; legal_name: string; tax_id: string; address: string; footer_note: string | null };
type InvoiceKey = "series" | "legal_name" | "tax_id" | "address" | "footer_note";

function InvoiceForm() {
  const [form, setForm] = useState<Record<InvoiceKey, string>>({ series: "", legal_name: "", tax_id: "", address: "", footer_note: "" });
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<{ settings: InvoiceSettings | null }>("/api/invoices/settings")
      .then((r) => r.settings && setForm({ ...r.settings, footer_note: r.settings.footer_note ?? "" }))
      .catch(() => setMessage(t("settings.invoices.error")));
  }, []);

  const save = (e: Event) => {
    e.preventDefault();
    api("/api/invoices/settings", { method: "PUT", body: JSON.stringify(form) })
      .then(() => setMessage(t("settings.invoices.saved")))
      .catch(() => setMessage(t("settings.invoices.error")));
  };

  return (
    <section class="card">
      <h2>{t("settings.invoices.title")}</h2>
      {message && <p role="status">{message}</p>}
      <form onSubmit={save}>
        {(["series", "legal_name", "tax_id", "address", "footer_note"] as InvoiceKey[]).map((key) => (
          <label key={key}>
            {t(`settings.invoices.${key}`)}{" "}
            <input value={form[key]} onInput={(e) => setForm({ ...form, [key]: e.currentTarget.value })} />
          </label>
        ))}{" "}
        <button type="submit" class="btn-primary">{t("settings.invoices.save")}</button>
      </form>
    </section>
  );
}

export default function Section() {
  const [admins, setAdmins] = useState<Admin[]>([]);
  const [me, setMe] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");

  const load = () =>
    api<Admin[]>("/api/auth/admins")
      .then(setAdmins)
      .catch(() => setError(t("settings.admins.error")));

  useEffect(() => {
    load();
    api<{ email: string }>("/api/auth/me")
      .then((r) => setMe(r.email))
      .catch(() => setError(t("settings.admins.error")));
  }, []);

  const change = async (request: Promise<unknown>) => {
    setError("");
    try {
      await request;
      await load();
      return true;
    } catch {
      setError(t("settings.admins.error"));
      return false;
    }
  };

  const add = async (e: Event) => {
    e.preventDefault();
    if (await change(api("/api/auth/admins", { method: "POST", body: JSON.stringify({ email }) }))) setEmail("");
  };

  return (
    <>
      <StoreSettings />
      <section class="card">
      <h2>{t("settings.admins.title")}</h2>
      {error && <p role="alert">{error}</p>}
      <ul>
        {admins.map((a) => (
          <li key={a.email}>
            {a.email}{" "}
            {a.email !== me && (
              <button type="button" class="btn-danger btn-sm" onClick={() => change(api(`/api/auth/admins/${encodeURIComponent(a.email)}`, { method: "DELETE" }))}>
                {t("settings.admins.remove")}
              </button>
            )}
          </li>
        ))}
      </ul>
      <form class="row" onSubmit={add}>
        <input
          type="email"
          required
          aria-label={t("settings.admins.email")}
          value={email}
          onInput={(e) => setEmail(e.currentTarget.value)}
        />{" "}
        <button type="submit" class="btn-primary">{t("settings.admins.add")}</button>
      </form>
      </section>
      <InvoiceForm />
    </>
  );
}

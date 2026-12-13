import { useEffect, useState } from "preact/hooks";
import { api } from "../../api";
import { t } from "../../i18n";

type Stripe = {
  mode: "test" | "live";
  enabled: boolean;
  allowed_countries: string[];
  collect_phone: boolean;
  allow_promotion_codes: boolean;
  statement_descriptor: string | null;
  payment_methods: string[];
  age_consent_text: string | null;
  secret_key: string | null;
};

export default function StripeSettings() {
  const [s, setS] = useState<Stripe | null>(null);
  const [key, setKey] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    api<Stripe>("/api/payments/stripe").then(setS, (e) => setMessage(String(e)));
  }, []);

  if (!s) return null;
  const patch = (change: Partial<Stripe>) => setS({ ...s, ...change });

  const save = () =>
    api<Stripe>("/api/payments/stripe", { method: "PUT", body: JSON.stringify({ ...s, secret_key: key || undefined }) })
      .then((data) => {
        setS(data);
        setKey("");
        setMessage(t("payments.saved"));
      })
      .catch((e) => setMessage(String(e)));

  const test = () =>
    api<{ ok: boolean; error?: string }>("/api/payments/stripe/test", { method: "POST" })
      .then((r) => setMessage(r.ok ? t("payments.stripe.connected") : `${t("payments.stripe.failed")}: ${r.error}`))
      .catch((e) => setMessage(String(e)));

  const toggleMethod = (id: string, on: boolean) =>
    patch({ payment_methods: on ? [...s.payment_methods, id] : s.payment_methods.filter((m) => m !== id) });
  const methodLabel = (id: string) => (id === "card" ? t("payments.stripe.card") : id === "ideal" ? "iDEAL" : id === "sepa_debit" ? "SEPA Direct Debit" : id[0].toUpperCase() + id.slice(1));

  return (
    <div>
      <h3>{t("payments.stripe.title")}</h3>
      {message && <p role="status">{message}</p>}
      <fieldset>
        <label>
          {t("payments.stripe.mode")}{" "}
          <select value={s.mode} onChange={(e) => patch({ mode: (e.target as HTMLSelectElement).value as Stripe["mode"] })}>
            <option value="test">Test</option>
            <option value="live">Live</option>
          </select>
        </label>{" "}
        <label>
          {t("payments.stripe.key")} <input aria-label={t("payments.stripe.key")} placeholder={s.secret_key ?? "sk_test_…"} value={key} onInput={(e) => setKey((e.target as HTMLInputElement).value)} />
        </label>
        <p><small>{t("payments.stripe.keyHint")}</small></p>
        <label><input type="checkbox" checked={s.enabled} onChange={(e) => patch({ enabled: (e.target as HTMLInputElement).checked })} /> {t("payments.stripe.enabled")}</label>{" "}
        <label><input type="checkbox" checked={s.collect_phone} onChange={(e) => patch({ collect_phone: (e.target as HTMLInputElement).checked })} /> {t("payments.stripe.phone")}</label>{" "}
        <label><input type="checkbox" checked={s.allow_promotion_codes} onChange={(e) => patch({ allow_promotion_codes: (e.target as HTMLInputElement).checked })} /> {t("payments.stripe.promotions")}</label>
        <p>
          {t("payments.stripe.paymentMethods")}:{" "}
          {["card", "bizum", "bancontact", "ideal", "sepa_debit", "klarna", "link"].map((id) => (
            <label key={id}>
              <input type="checkbox" checked={s.payment_methods.includes(id)} onChange={(e) => toggleMethod(id, (e.target as HTMLInputElement).checked)} /> {methodLabel(id)}
            </label>
          ))}
        </p>
        <p>
          <label>
            {t("payments.stripe.countries")}{" "}
            <input value={s.allowed_countries.join(",")} onInput={(e) => patch({ allowed_countries: (e.target as HTMLInputElement).value.split(",").map((c) => c.trim().toUpperCase()).filter(Boolean) })} />
          </label>{" "}
          <label>
            {t("payments.stripe.descriptor")}{" "}
            <input maxLength={22} value={s.statement_descriptor ?? ""} onInput={(e) => patch({ statement_descriptor: (e.target as HTMLInputElement).value || null })} />
          </label>
        </p>
        <p>
          <label>
            {t("payments.stripe.ageText")}{" "}
            <input maxLength={300} value={s.age_consent_text ?? ""} onInput={(e) => patch({ age_consent_text: (e.target as HTMLInputElement).value || null })} />
          </label>
          <br />
          <small>{t("payments.stripe.termsHint")}</small>
        </p>
      </fieldset>
      <p>
        <button type="button" class="btn-primary" onClick={save}>{t("payments.stripe.save")}</button>{" "}
        <button type="button" onClick={test}>{t("payments.stripe.test")}</button>
      </p>
    </div>
  );
}

import { useEffect, useState } from "preact/hooks";
import { api } from "../../api";
import { t } from "../../i18n";
import StripeSettings from "./stripe";

type Method = { id: string; name: string; instructions_md: string; surcharge_cents: number; enabled: boolean };
type Rate = {
  id: string;
  name: string;
  countries: string[];
  min_subtotal_cents?: number;
  max_subtotal_cents?: number;
  price_cents: number;
  free_over_cents?: number;
};
type Options = { expiry_days: number; terms_page_slug: string | null };

const num = (v: string) => (v === "" ? undefined : Number(v));

export default function Section() {
  const [methods, setMethods] = useState<Method[]>([]);
  const [rates, setRates] = useState<Rate[]>([]);
  const [options, setOptions] = useState<Options>({ expiry_days: 3, terms_page_slug: null });
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<{ methods: Method[] }>("/api/payments/manual").then((r) => setMethods(r.methods));
    api<{ rates: Rate[] }>("/api/payments/shipping").then((r) => setRates(r.rates));
    api<{ options: Options }>("/api/payments/options").then((r) => setOptions(r.options));
  }, []);

  const save = (path: string, body: unknown) =>
    api(path, { method: "PUT", body: JSON.stringify(body) })
      .then(() => setMessage(t("payments.saved")))
      .catch((e) => setMessage(String(e)));

  const patch = <T,>(list: T[], i: number, change: Partial<T>): T[] => list.map((x, n) => (n === i ? { ...x, ...change } : x));
  const without = <T,>(list: T[], i: number): T[] => list.filter((_, n) => n !== i);

  return (
    <div>
      <StripeSettings />
      {message && <p role="status">{message}</p>}

      <h3>{t("payments.methods")}</h3>
      {methods.map((m, i) => (
        <fieldset key={i}>
          <label>{t("payments.id")} <input value={m.id} onInput={(e) => setMethods(patch(methods, i, { id: (e.target as HTMLInputElement).value }))} /></label>{" "}
          <label>{t("payments.name")} <input value={m.name} onInput={(e) => setMethods(patch(methods, i, { name: (e.target as HTMLInputElement).value }))} /></label>{" "}
          <label>{t("payments.surcharge")} <input type="number" value={m.surcharge_cents} onInput={(e) => setMethods(patch(methods, i, { surcharge_cents: Number((e.target as HTMLInputElement).value) }))} /></label>{" "}
          <label><input type="checkbox" checked={m.enabled} onChange={(e) => setMethods(patch(methods, i, { enabled: (e.target as HTMLInputElement).checked }))} /> {t("payments.enabled")}</label>
          <textarea rows={4} value={m.instructions_md} onInput={(e) => setMethods(patch(methods, i, { instructions_md: (e.target as HTMLTextAreaElement).value }))} />
          <p><small>{t("payments.variables")}</small> <button type="button" class="btn-danger" onClick={() => setMethods(without(methods, i))}>{t("payments.remove")}</button></p>
        </fieldset>
      ))}
      <p>
        <button type="button" onClick={() => setMethods([...methods, { id: "", name: "", instructions_md: "", surcharge_cents: 0, enabled: true }])}>{t("payments.add")}</button>{" "}
        <button type="button" class="btn-primary" onClick={() => save("/api/payments/manual", { methods })}>{t("payments.save")}</button>
      </p>

      <h3>{t("payments.shipping")}</h3>
      {rates.map((r, i) => (
        <fieldset key={i}>
          <label>{t("payments.id")} <input value={r.id} onInput={(e) => setRates(patch(rates, i, { id: (e.target as HTMLInputElement).value }))} /></label>{" "}
          <label>{t("payments.name")} <input value={r.name} onInput={(e) => setRates(patch(rates, i, { name: (e.target as HTMLInputElement).value }))} /></label>{" "}
          <label>{t("payments.countries")} <input value={r.countries.join(",")} onInput={(e) => setRates(patch(rates, i, { countries: (e.target as HTMLInputElement).value.split(",").map((c) => c.trim().toUpperCase()).filter(Boolean) }))} /></label>{" "}
          <label>{t("payments.min")} <input type="number" value={r.min_subtotal_cents ?? ""} onInput={(e) => setRates(patch(rates, i, { min_subtotal_cents: num((e.target as HTMLInputElement).value) }))} /></label>{" "}
          <label>{t("payments.max")} <input type="number" value={r.max_subtotal_cents ?? ""} onInput={(e) => setRates(patch(rates, i, { max_subtotal_cents: num((e.target as HTMLInputElement).value) }))} /></label>{" "}
          <label>{t("payments.price")} <input type="number" value={r.price_cents} onInput={(e) => setRates(patch(rates, i, { price_cents: Number((e.target as HTMLInputElement).value) }))} /></label>{" "}
          <label>{t("payments.freeOver")} <input type="number" value={r.free_over_cents ?? ""} onInput={(e) => setRates(patch(rates, i, { free_over_cents: num((e.target as HTMLInputElement).value) }))} /></label>{" "}
          <button type="button" class="btn-danger" onClick={() => setRates(without(rates, i))}>{t("payments.remove")}</button>
        </fieldset>
      ))}
      <p>
        <button type="button" onClick={() => setRates([...rates, { id: "", name: "", countries: ["ES"], price_cents: 0 }])}>{t("payments.add")}</button>{" "}
        <button type="button" class="btn-primary" onClick={() => save("/api/payments/shipping", { rates })}>{t("payments.save")}</button>
      </p>

      <h3>{t("payments.options")}</h3>
      <p>
        <label>{t("payments.expiryDays")} <input type="number" min={1} max={30} value={options.expiry_days} onInput={(e) => setOptions({ ...options, expiry_days: Number((e.target as HTMLInputElement).value) })} /></label>{" "}
        <label>{t("payments.termsSlug")} <input value={options.terms_page_slug ?? ""} onInput={(e) => setOptions({ ...options, terms_page_slug: (e.target as HTMLInputElement).value || null })} /></label>{" "}
        <button type="button" class="btn-primary" onClick={() => save("/api/payments/options", { options })}>{t("payments.save")}</button>
      </p>
    </div>
  );
}

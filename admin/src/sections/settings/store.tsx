import { useEffect, useState } from "preact/hooks";
import { api } from "../../api";
import { t } from "../../i18n";

type Value = string | number | boolean | null;
type Hours = { open: string; close: string; tz: string };

const TEXT_FIELDS = ["name", "url", "currency", "legal_name", "registry", "tax_id", "address", "email", "phone", "age_notice"] as const;
const ROUTES = ["product", "category", "page", "products", "cart", "checkout", "checkout_success", "checkout_cancel"] as const;
const blankHours: Hours = { open: "", close: "", tz: "" };

export default function StoreSettings() {
  const [store, setStore] = useState<Record<string, Value>>({});
  const [routes, setRoutes] = useState<Record<string, string>>({});
  const [hours, setHours] = useState<Hours>(blankHours);
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<{ store: Record<string, Value>; routes: Record<string, string>; hours: Hours | null }>("/api/pages/store").then(
      (r) => {
        setStore(r.store);
        setRoutes(r.routes);
        setHours(r.hours ?? blankHours);
      },
      () => setMessage(t("settings.store.error")),
    );
  }, []);

  const save = (e: Event) => {
    e.preventDefault();
    const body = {
      store: { ...store, currency: store.currency || "EUR", min_age: Number(store.min_age ?? 18) },
      routes,
      hours: hours.open && hours.close && hours.tz ? hours : null,
    };
    api("/api/pages/store", { method: "PUT", body: JSON.stringify(body) }).then(
      () => setMessage(t("settings.store.saved")),
      () => setMessage(t("settings.store.error")),
    );
  };

  const text = (key: (typeof TEXT_FIELDS)[number], label: string) => (
    <label>
      {label}{" "}
      <input value={String(store[key] ?? "")} onInput={(e) => setStore({ ...store, [key]: (e.target as HTMLInputElement).value })} />
    </label>
  );

  return (
    <section class="card">
      <h2>{t("settings.store.title")}</h2>
      {message && <p role="status">{message}</p>}
      <form onSubmit={save}>
        <fieldset>
          <legend>{t("settings.store.identity")}</legend>
          {text("name", t("settings.store.name"))}{" "}
          {text("url", t("settings.store.url"))}{" "}
          {text("currency", t("settings.store.currency"))}{" "}
          {text("legal_name", t("settings.store.legalName"))}{" "}
          {text("tax_id", t("settings.store.taxId"))}{" "}
          {text("registry", t("settings.store.registry"))}{" "}
          {text("address", t("settings.store.address"))}{" "}
          {text("email", t("settings.store.email"))}{" "}
          {text("phone", t("settings.store.phone"))}
        </fieldset>
        <fieldset>
          <legend>{t("settings.store.age")}</legend>
          <label>
            <input type="checkbox" checked={store.age_gate === true} onChange={(e) => setStore({ ...store, age_gate: (e.target as HTMLInputElement).checked })} />{" "}
            {t("settings.store.ageGate")}
          </label>{" "}
          <label>
            {t("settings.store.minAge")}{" "}
            <input type="number" min={0} max={99} value={String(store.min_age ?? 18)} onInput={(e) => setStore({ ...store, min_age: (e.target as HTMLInputElement).value })} />
          </label>
          {text("age_notice", t("settings.store.ageNotice"))}
        </fieldset>
        <fieldset>
          <legend>{t("settings.store.hours")}</legend>
          {(["open", "close", "tz"] as const).map((key) => (
            <label key={key}>
              {t(`settings.store.hours.${key}`)}{" "}
              <input value={hours[key]} placeholder={key === "tz" ? "Europe/Madrid" : "09:00"} onInput={(e) => setHours({ ...hours, [key]: (e.target as HTMLInputElement).value })} />
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>{t("settings.store.routes")}</legend>
          {ROUTES.map((name) => (
            <label key={name}>
              {t(`settings.store.route.${name}`)}{" "}
              <input value={routes[name] ?? ""} onInput={(e) => setRoutes({ ...routes, [name]: (e.target as HTMLInputElement).value })} />
            </label>
          ))}
        </fieldset>
        <button type="submit" class="btn-primary">{t("settings.store.save")}</button>
      </form>
    </section>
  );
}

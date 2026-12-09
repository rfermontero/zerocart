import { useEffect, useState } from "preact/hooks";
import { api } from "../../api";
import { t } from "../../i18n";
import StoreSettings from "./store";

type Admin = { email: string; created_at: number };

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
    <div>
      <StoreSettings />
      <section>
      <h2>{t("settings.admins.title")}</h2>
      {error && <p role="alert">{error}</p>}
      <ul>
        {admins.map((a) => (
          <li key={a.email}>
            {a.email}{" "}
            {a.email !== me && (
              <button type="button" onClick={() => change(api(`/api/auth/admins/${encodeURIComponent(a.email)}`, { method: "DELETE" }))}>
                {t("settings.admins.remove")}
              </button>
            )}
          </li>
        ))}
      </ul>
      <form onSubmit={add}>
        <input
          type="email"
          required
          aria-label={t("settings.admins.email")}
          value={email}
          onInput={(e) => setEmail(e.currentTarget.value)}
        />{" "}
        <button type="submit">{t("settings.admins.add")}</button>
      </form>
      </section>
    </div>
  );
}

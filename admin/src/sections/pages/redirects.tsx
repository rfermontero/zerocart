import { useEffect, useState } from "preact/hooks";
import { api } from "../../api";
import { t } from "../../i18n";

type Redirect = { from_path: string; to_path: string; source: "auto" | "manual" };

export default function Redirects() {
  const [list, setList] = useState<Redirect[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [message, setMessage] = useState("");

  const load = () => api<Redirect[]>("/api/pages/redirects").then(setList, () => setMessage(t("pages.error")));
  useEffect(() => {
    load();
  }, []);

  const add = async (e: Event) => {
    e.preventDefault();
    try {
      await api("/api/pages/redirects", { method: "POST", body: JSON.stringify({ from, to }) });
      setFrom("");
      setTo("");
      await load();
    } catch {
      setMessage(t("pages.error"));
    }
  };

  const remove = async (path: string) => {
    await api(`/api/pages/redirects?from=${encodeURIComponent(path)}`, { method: "DELETE" }).catch(() => setMessage(t("pages.error")));
    await load();
  };

  return (
    <section>
      {message && <p role="status">{message}</p>}
      {list.length === 0 && <p class="empty">{t("pages.redirects.empty")}</p>}
      {list.length > 0 && (
        <ul>
          {list.map((r) => (
            <li key={r.from_path}>
              {r.from_path} → {r.to_path} <small>{t(`pages.redirects.${r.source}`)}</small>{" "}
              <button type="button" class="btn-danger btn-sm" onClick={() => remove(r.from_path)}>{t("pages.delete")}</button>
            </li>
          ))}
        </ul>
      )}
      <form class="row" onSubmit={add}>
        <input aria-label={t("pages.redirects.from")} placeholder="/viejo" value={from} onInput={(e) => setFrom((e.target as HTMLInputElement).value)} required />{" "}
        <input aria-label={t("pages.redirects.to")} placeholder="/products/camiseta" value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} required />{" "}
        <button type="submit" class="btn-primary">{t("pages.redirects.add")}</button>
      </form>
    </section>
  );
}

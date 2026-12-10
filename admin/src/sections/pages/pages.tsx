import { useEffect, useState } from "preact/hooks";
import { api } from "../../api";
import { t } from "../../i18n";

type Page = {
  id: number;
  slug: string;
  title: string;
  body_md: string;
  template: string | null;
  status: "draft" | "published";
  seo_title: string | null;
  seo_description: string | null;
};
const blank: Page = { id: 0, slug: "", title: "", body_md: "", template: null, status: "draft", seo_title: null, seo_description: null };

export default function Pages() {
  const [list, setList] = useState<Page[]>([]);
  const [current, setCurrent] = useState<Page | null>(null);
  const [message, setMessage] = useState("");

  const load = () => api<Page[]>("/api/pages").then(setList, () => setMessage(t("pages.error")));
  useEffect(() => {
    load();
  }, []);

  const save = async (e: Event) => {
    e.preventDefault();
    if (!current) return;
    try {
      await api(current.id ? `/api/pages/${current.id}` : "/api/pages", { method: current.id ? "PUT" : "POST", body: JSON.stringify(current) });
      setCurrent(null);
      setMessage(t("pages.saved"));
      await load();
    } catch {
      setMessage(t("pages.error"));
    }
  };

  const seedLegal = () =>
    api<{ created: string[]; skipped: string[] }>("/api/pages/seed-legal", { method: "POST" })
      .then((r) => {
        setMessage(t("pages.legal.created").replace("{count}", String(r.created.length)));
        return load();
      })
      .catch(() => setMessage(t("pages.error")));

  const remove = async (id: number) => {
    await api(`/api/pages/${id}`, { method: "DELETE" }).catch(() => setMessage(t("pages.error")));
    await load();
  };

  const field = (key: "slug" | "title" | "template" | "seo_title" | "seo_description", label: string) =>
    current && (
      <label>
        {label}{" "}
        <input value={current[key] ?? ""} onInput={(e) => setCurrent({ ...current, [key]: (e.target as HTMLInputElement).value || null })} />
      </label>
    );

  return (
    <section>
      {message && <p role="status">{message}</p>}
      <p>
        <button type="button" class="btn-primary" onClick={() => setCurrent(blank)}>{t("pages.new")}</button>{" "}
        <button type="button" onClick={seedLegal}>{t("pages.legal.seed")}</button>
      </p>
      {list.length === 0 && <p class="empty">{t("pages.empty")}</p>}
      {list.length > 0 && (
        <ul>
          {list.map((p) => (
            <li key={p.id}>
              {p.title} <small>/{p.slug} · {t(`pages.status.${p.status}`)}</small>{" "}
              <button type="button" class="btn-sm" onClick={() => setCurrent(p)}>{t("pages.edit")}</button>{" "}
              <button type="button" class="btn-danger btn-sm" onClick={() => remove(p.id)}>{t("pages.delete")}</button>
            </li>
          ))}
        </ul>
      )}
      {current && (
        <form onSubmit={save}>
          {field("slug", t("pages.slug"))}{" "}
          {field("title", t("pages.pageTitle"))}{" "}
          {field("template", t("pages.template"))}
          <label>
            {t("pages.status")}{" "}
            <select value={current.status} onChange={(e) => setCurrent({ ...current, status: (e.target as HTMLSelectElement).value as Page["status"] })}>
              <option value="draft">{t("pages.status.draft")}</option>
              <option value="published">{t("pages.status.published")}</option>
            </select>
          </label>
          <p>
            <textarea rows={14} aria-label={t("pages.body")} value={current.body_md} onInput={(e) => setCurrent({ ...current, body_md: (e.target as HTMLTextAreaElement).value })} />
          </p>
          <p>
            {field("seo_title", t("pages.seoTitle"))}{" "}
            {field("seo_description", t("pages.seoDescription"))}
          </p>
          <p>
            <button type="submit" class="btn-primary">{t("pages.save")}</button>{" "}
            <button type="button" onClick={() => setCurrent(null)}>{t("pages.cancel")}</button>
          </p>
        </form>
      )}
    </section>
  );
}

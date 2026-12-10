import { useEffect, useState } from "preact/hooks";
import { api } from "../../api";
import { t } from "../../i18n";

type Item = { label: string; type: "url" | "page" | "category" | "product"; value: string };
type Menus = Record<string, Item[]>;

const HANDLES = ["header", "footer"] as const;
const TYPES: Item["type"][] = ["url", "page", "category", "product"];

export default function Menus() {
  const [menus, setMenus] = useState<Menus>({ header: [], footer: [] });
  const [slugs, setSlugs] = useState<Record<string, string[]>>({ page: [], category: [], product: [] });
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<{ menus: Menus }>("/api/pages/menus").then((r) => setMenus({ header: [], footer: [], ...r.menus }), () => setMessage(t("pages.error")));
    Promise.all([
      api<{ slug: string }[]>("/api/pages"),
      api<{ slug: string }[]>("/api/catalog/categories"),
      api<{ slug: string }[]>("/api/catalog/products"),
    ]).then(([pages, categories, products]) =>
      setSlugs({ page: pages.map((p) => p.slug), category: categories.map((c) => c.slug), product: products.map((p) => p.slug) }),
    );
  }, []);

  const update = (handle: string, items: Item[]) => setMenus({ ...menus, [handle]: items });
  const move = (handle: string, i: number, by: number) => {
    const items = [...menus[handle]];
    [items[i], items[i + by]] = [items[i + by], items[i]];
    update(handle, items);
  };
  const edit = (handle: string, i: number, change: Partial<Item>) => update(handle, menus[handle].map((x, n) => (n === i ? { ...x, ...change } : x)));

  const save = () =>
    api("/api/pages/menus", { method: "PUT", body: JSON.stringify({ menus }) })
      .then(() => setMessage(t("pages.saved")))
      .catch(() => setMessage(t("pages.error")));

  return (
    <section>
      {message && <p role="status">{message}</p>}
      {HANDLES.map((handle) => (
        <fieldset key={handle}>
          <legend>{t(`pages.menus.${handle}`)}</legend>
          {menus[handle].map((item, i) => (
            <p key={i}>
              <input aria-label={t("pages.menus.label")} value={item.label} onInput={(e) => edit(handle, i, { label: (e.target as HTMLInputElement).value })} />{" "}
              <select aria-label={t("pages.menus.type")} value={item.type} onChange={(e) => edit(handle, i, { type: (e.target as HTMLSelectElement).value as Item["type"], value: "" })}>
                {TYPES.map((type) => <option key={type} value={type}>{t(`pages.menus.type.${type}`)}</option>)}
              </select>{" "}
              <input aria-label={t("pages.menus.value")} list={`zc-${item.type}`} value={item.value} onInput={(e) => edit(handle, i, { value: (e.target as HTMLInputElement).value })} />{" "}
              <button type="button" aria-label={t("pages.menus.up")} disabled={i === 0} onClick={() => move(handle, i, -1)}>↑</button>{" "}
              <button type="button" aria-label={t("pages.menus.down")} disabled={i === menus[handle].length - 1} onClick={() => move(handle, i, 1)}>↓</button>{" "}
              <button type="button" class="btn-danger" onClick={() => update(handle, menus[handle].filter((_, n) => n !== i))}>{t("pages.delete")}</button>
            </p>
          ))}
          <button type="button" onClick={() => update(handle, [...menus[handle], { label: "", type: "page", value: "" }])}>{t("pages.menus.add")}</button>
        </fieldset>
      ))}
      {TYPES.filter((type) => type !== "url").map((type) => (
        <datalist key={type} id={`zc-${type}`}>
          {slugs[type].map((slug) => <option key={slug} value={slug} />)}
        </datalist>
      ))}
      <p>
        <button type="button" class="btn-primary" onClick={save}>{t("pages.save")}</button>
      </p>
    </section>
  );
}

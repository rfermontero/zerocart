import { useEffect, useState } from "preact/hooks";
import { t } from "../../i18n";
import { Loading } from "../../shell";
import { type Category, call, errorText } from "./api";

type Draft = Omit<Category, "id" | "parent_id" | "description" | "seo_title" | "seo_description" | "position"> & {
  parent_id: string;
  position: string;
  description: string;
  seo_title: string;
  seo_description: string;
};

const emptyDraft = (): Draft => ({ slug: "", name: "", parent_id: "", position: "0", description: "", seo_title: "", seo_description: "" });

const toDraft = (c: Category): Draft => ({
  slug: c.slug,
  name: c.name,
  parent_id: c.parent_id == null ? "" : String(c.parent_id),
  position: String(c.position),
  description: c.description ?? "",
  seo_title: c.seo_title ?? "",
  seo_description: c.seo_description ?? "",
});

const toPayload = (d: Draft) => ({
  slug: d.slug,
  name: d.name,
  parent_id: d.parent_id === "" ? null : Number(d.parent_id),
  position: Number(d.position) || 0,
  description: d.description || null,
  seo_title: d.seo_title || null,
  seo_description: d.seo_description || null,
});

export function CategoriesView() {
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [error, setError] = useState("");

  const load = () => call<Category[]>("GET", "/categories").then(setCategories, (e) => setError(errorText(e)));
  useEffect(() => {
    load();
  }, []);

  if (editing !== null) {
    return (
      <CategoryForm
        id={editing}
        categories={categories ?? []}
        onDone={() => {
          setEditing(null);
          load();
        }}
      />
    );
  }

  return (
    <section>
      <div class="toolbar">
        <button type="button" class="btn-primary" onClick={() => setEditing("new")}>{t("catalog.category.new")}</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!categories && !error && <Loading />}
      {categories && categories.length === 0 && <p class="empty">{t("catalog.empty.categories")}</p>}
      {categories && categories.length > 0 && (
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t("catalog.category.name")}</th>
                <th>{t("catalog.category.slug")}</th>
                <th>{t("catalog.category.parent")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {categories.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td>{c.slug}</td>
                  <td>{categories.find((p) => p.id === c.parent_id)?.name ?? ""}</td>
                  <td class="num">
                    <button type="button" class="btn-ghost btn-sm" onClick={() => setEditing(c.id)}>{t("catalog.edit")}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function CategoryForm({ id, categories, onDone }: { id: number | "new"; categories: Category[]; onDone: () => void }) {
  const [draft, setDraft] = useState<Draft>(() => {
    const current = categories.find((c) => c.id === id);
    return current ? toDraft(current) : emptyDraft();
  });
  const [error, setError] = useState("");

  const update = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  async function save(e: Event) {
    e.preventDefault();
    setError("");
    try {
      await (id === "new" ? call("POST", "/categories", toPayload(draft)) : call("PUT", `/categories/${id}`, toPayload(draft)));
      onDone();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function remove() {
    if (id === "new" || !confirm(t("catalog.confirmDelete"))) return;
    try {
      await call("DELETE", `/categories/${id}`);
      onDone();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <form onSubmit={save}>
      <label>
        {t("catalog.category.name")}
        <input required value={draft.name} onInput={(e) => update({ name: e.currentTarget.value })} />
      </label>
      <label>
        {t("catalog.category.slug")}
        <input required pattern="[a-z0-9]+(-[a-z0-9]+)*" value={draft.slug} onInput={(e) => update({ slug: e.currentTarget.value })} />
      </label>
      <label>
        {t("catalog.category.parent")}
        <select value={draft.parent_id} onChange={(e) => update({ parent_id: e.currentTarget.value })}>
          <option value="">{t("catalog.none")}</option>
          {categories.filter((c) => c.id !== id).map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      </label>
      <label>
        {t("catalog.category.position")}
        <input type="number" min="0" value={draft.position} onInput={(e) => update({ position: e.currentTarget.value })} />
      </label>
      <label>
        {t("catalog.description")}
        <textarea value={draft.description} onInput={(e) => update({ description: e.currentTarget.value })} />
      </label>
      <label>
        {t("catalog.seo.title")}
        <input maxLength={200} value={draft.seo_title} onInput={(e) => update({ seo_title: e.currentTarget.value })} />
      </label>
      <label>
        {t("catalog.seo.description")}
        <textarea maxLength={500} value={draft.seo_description} onInput={(e) => update({ seo_description: e.currentTarget.value })} />
      </label>
      {error && <p role="alert">{error}</p>}
      <div class="actions">
        <button type="submit" class="btn-primary">{t("catalog.save")}</button>
        <button type="button" onClick={onDone}>{t("catalog.back")}</button>
        {id !== "new" && <button type="button" class="btn-danger" onClick={remove}>{t("catalog.delete")}</button>}
      </div>
    </form>
  );
}

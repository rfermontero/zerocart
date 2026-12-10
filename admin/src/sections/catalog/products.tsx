import { useEffect, useState } from "preact/hooks";
import { t } from "../../i18n";
import { type Category, type ComponentOption, call, errorText, type FieldDef, type Image, type Product } from "./api";
import { Loading } from "../../shell";
import { ProductImages } from "./images";

type ListRow = { id: number; name: string; status: string; price_cents: number | null };

type VariantDraft = { id?: number; sku: string; options: string; price: string; stock: string };

type ComponentDraft = { variant_id: string; quantity: string };

type Draft = {
  slug: string;
  name: string;
  description: string;
  status: string;
  vat: string;
  min_age: string;
  seo_title: string;
  seo_description: string;
  custom: Record<string, string | number | boolean>;
  kind: string;
  components: ComponentDraft[];
  category_ids: number[];
  variants: VariantDraft[];
};

const emptyDraft = (): Draft => ({
  slug: "",
  name: "",
  description: "",
  status: "draft",
  vat: "21",
  min_age: "",
  seo_title: "",
  seo_description: "",
  custom: {},
  kind: "simple",
  components: [],
  category_ids: [],
  variants: [{ sku: "", options: "", price: "0", stock: "" }],
});

const formatOptions = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${k}=${v}`).join(", ");

function parseOptions(s: string): Record<string, string> {
  return Object.fromEntries(
    s
      .split(",")
      .map((pair) => pair.split("=").map((x) => x.trim()))
      .filter(([k, v]) => k && v !== undefined),
  );
}

const toDraft = (p: Product): Draft => ({
  slug: p.slug,
  name: p.name,
  description: p.description ?? "",
  status: p.status,
  vat: String(p.vat_rate_bp / 100),
  min_age: p.min_age == null ? "" : String(p.min_age),
  seo_title: p.seo_title ?? "",
  seo_description: p.seo_description ?? "",
  custom: p.custom,
  kind: p.kind,
  components: p.components.map((c) => ({ variant_id: String(c.variant_id), quantity: String(c.quantity) })),
  category_ids: p.category_ids,
  variants: p.variants.map((v) => ({
    id: v.id,
    sku: v.sku ?? "",
    options: formatOptions(v.options),
    price: String(v.price_cents / 100),
    stock: v.stock == null ? "" : String(v.stock),
  })),
});

const toPayload = (d: Draft) => ({
  slug: d.slug,
  name: d.name,
  description: d.description || null,
  status: d.status,
  kind: d.kind,
  vat_rate_bp: Math.round(Number(d.vat) * 100),
  min_age: d.min_age === "" ? null : Number(d.min_age),
  custom: Object.fromEntries(Object.entries(d.custom).filter(([, v]) => v !== "")),
  seo_title: d.seo_title || null,
  seo_description: d.seo_description || null,
  category_ids: d.category_ids,
  components: d.kind === "bundle" ? d.components.map((c) => ({ variant_id: Number(c.variant_id), quantity: Number(c.quantity) })) : [],
  variants: d.variants.map((v) => ({
    id: v.id,
    sku: v.sku || null,
    options: parseOptions(v.options),
    price_cents: Math.round(Number(v.price) * 100),
    stock: v.stock === "" ? null : Number(v.stock),
  })),
});

export default function ProductsView() {
  const [rows, setRows] = useState<ListRow[] | null>(null);
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [error, setError] = useState("");

  const load = () => call<ListRow[]>("GET", "/products").then(setRows, (e) => setError(errorText(e)));
  useEffect(() => {
    if (editing === null) load();
  }, [editing]);

  if (editing !== null) {
    return <ProductForm id={editing} onOpen={setEditing} onBack={() => setEditing(null)} />;
  }

  return (
    <section>
      <div class="toolbar">
        <button type="button" class="btn-primary" onClick={() => setEditing("new")}>{t("catalog.product.new")}</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!rows && !error && <Loading />}
      {rows && rows.length === 0 && <p class="empty">{t("catalog.empty.products")}</p>}
      {rows && rows.length > 0 && (
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t("catalog.product.name")}</th>
                <th>{t("catalog.product.status")}</th>
                <th class="num">{t("catalog.product.price")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.name}</td>
                  <td>
                    <span class={`badge ${r.status === "active" ? "tone-success" : ""}`}>{t(`catalog.status.${r.status}`)}</span>
                  </td>
                  <td class="num">{r.price_cents == null ? "" : (r.price_cents / 100).toFixed(2)}</td>
                  <td class="num">
                    <button type="button" class="btn-ghost btn-sm" onClick={() => setEditing(r.id)}>{t("catalog.edit")}</button>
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

function ProductForm({ id, onOpen, onBack }: { id: number | "new"; onOpen: (id: number) => void; onBack: () => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [product, setProduct] = useState<Product | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [parts, setParts] = useState<ComponentOption[]>([]);
  const [schema, setSchema] = useState<FieldDef[]>([]);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    Promise.all([call<Category[]>("GET", "/categories"), call<FieldDef[]>("GET", "/product-fields"), call<ComponentOption[]>("GET", "/components")]).then(
      ([c, s, p]) => {
        setCategories(c);
        setSchema(s);
        setParts(p);
      },
      (e) => setError(errorText(e)),
    );
  }, []);

  useEffect(() => {
    setError("");
    setSaved(false);
    if (id === "new") {
      setProduct(null);
      setDraft(emptyDraft());
      return;
    }
    loadProduct(id);
  }, [id]);

  function loadProduct(productId: number) {
    call<Product>("GET", `/products/${productId}`).then(
      (p) => {
        setProduct(p);
        setDraft(toDraft(p));
      },
      (e) => setError(errorText(e)),
    );
  }

  if (!draft) return error ? <p role="alert">{error}</p> : <Loading />;

  const update = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const updateVariant = (i: number, patch: Partial<VariantDraft>) =>
    update({ variants: draft.variants.map((v, j) => (j === i ? { ...v, ...patch } : v)) });
  const toggleCategory = (cid: number) =>
    update({ category_ids: draft.category_ids.includes(cid) ? draft.category_ids.filter((x) => x !== cid) : [...draft.category_ids, cid] });

  async function save(e: Event) {
    e.preventDefault();
    setError("");
    setSaved(false);
    try {
      const body = toPayload(draft!);
      const result = await call<Product>(id === "new" ? "POST" : "PUT", id === "new" ? "/products" : `/products/${id}`, body);
      setSaved(true);
      if (id === "new") onOpen(result.id);
      else {
        setProduct(result);
        setDraft(toDraft(result));
      }
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function archive() {
    if (id === "new" || !confirm(t("catalog.confirmArchive"))) return;
    try {
      await call("DELETE", `/products/${id}`);
      onBack();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <form onSubmit={save}>
      <label>
        {t("catalog.product.name")}
        <input required maxLength={200} value={draft.name} onInput={(e) => update({ name: e.currentTarget.value })} />
      </label>
      <label>
        {t("catalog.product.slug")}
        <input required value={draft.slug} onInput={(e) => update({ slug: e.currentTarget.value })} />
      </label>
      <label>
        {t("catalog.product.status")}
        <select value={draft.status} onChange={(e) => update({ status: e.currentTarget.value })}>
          {["draft", "active", "archived"].map((s) => (
            <option key={s} value={s}>{t(`catalog.status.${s}`)}</option>
          ))}
        </select>
      </label>
      <label>
        {t("catalog.product.kind")}
        <select value={draft.kind} onChange={(e) => update({ kind: e.currentTarget.value })}>
          <option value="simple">{t("catalog.kind.simple")}</option>
          <option value="bundle">{t("catalog.kind.bundle")}</option>
        </select>
      </label>
      <label>
        {t("catalog.product.vat")}
        <input type="number" required min="0" max="100" step="0.01" value={draft.vat} onInput={(e) => update({ vat: e.currentTarget.value })} />
      </label>
      <label>
        {t("catalog.product.minAge")}
        <input type="number" min="0" max="99" value={draft.min_age} onInput={(e) => update({ min_age: e.currentTarget.value })} />
      </label>
      <label>
        {t("catalog.description")}
        <textarea value={draft.description} onInput={(e) => update({ description: e.currentTarget.value })} />
      </label>

      <fieldset>
        <legend>{t("catalog.categories")}</legend>
        {categories.map((c) => (
          <label key={c.id}>
            <input type="checkbox" checked={draft.category_ids.includes(c.id)} onChange={() => toggleCategory(c.id)} />
            {c.name}
          </label>
        ))}
      </fieldset>

      <fieldset>
        <legend>{t("catalog.variants")}</legend>
        <div class="variant-row variant-head" aria-hidden="true">
          <span>{t("catalog.variant.col.sku")}</span>
          <span>{t("catalog.variant.col.options")}</span>
          <span>{t("catalog.variant.col.price")}</span>
          <span>{t("catalog.variant.col.stock")}</span>
          <span />
        </div>
        {draft.variants.map((v, i) => (
          <div class="variant-row" key={v.id ?? `new-${i}`}>
            <input aria-label={t("catalog.variant.col.sku")} placeholder={t("catalog.variant.sku")} value={v.sku} onInput={(e) => updateVariant(i, { sku: e.currentTarget.value })} />
            <input aria-label={t("catalog.variant.col.options")} placeholder={t("catalog.variant.options")} value={v.options} onInput={(e) => updateVariant(i, { options: e.currentTarget.value })} />
            <input type="number" min="0" step="0.01" aria-label={t("catalog.variant.col.price")} placeholder={t("catalog.variant.price")} value={v.price} onInput={(e) => updateVariant(i, { price: e.currentTarget.value })} />
            <input type="number" min="0" aria-label={t("catalog.variant.col.stock")} placeholder={t("catalog.variant.stock")} value={v.stock} onInput={(e) => updateVariant(i, { stock: e.currentTarget.value })} />
            <button type="button" class="btn-danger" onClick={() => update({ variants: draft.variants.filter((_, j) => j !== i) })}>{t("catalog.delete")}</button>
          </div>
        ))}
        <button type="button" onClick={() => update({ variants: [...draft.variants, { sku: "", options: "", price: "0", stock: "" }] })}>
          {t("catalog.variant.add")}
        </button>
      </fieldset>

      {draft.kind === "bundle" && (
        <fieldset>
          <legend>{t("catalog.components")}</legend>
          {draft.components.map((c, i) => (
            <div key={i}>
              <select value={c.variant_id} onChange={(e) => update({ components: draft.components.map((x, j) => (j === i ? { ...x, variant_id: e.currentTarget.value } : x)) })}>
                <option value="" />
                {parts.map((p) => (
                  <option key={p.variant_id} value={p.variant_id}>{Object.keys(p.options).length ? `${p.name} (${formatOptions(p.options)})` : p.name}</option>
                ))}
              </select>
              <input type="number" min="1" max="99" aria-label={t("catalog.component.qty")} value={c.quantity} onInput={(e) => update({ components: draft.components.map((x, j) => (j === i ? { ...x, quantity: e.currentTarget.value } : x)) })} />
              <button type="button" class="btn-danger" onClick={() => update({ components: draft.components.filter((_, j) => j !== i) })}>{t("catalog.delete")}</button>
            </div>
          ))}
          <button type="button" onClick={() => update({ components: [...draft.components, { variant_id: "", quantity: "1" }] })}>{t("catalog.component.add")}</button>
        </fieldset>
      )}

      {schema.length > 0 && (
        <fieldset>
          <legend>{t("catalog.customFields")}</legend>
          {schema.map((f) => (
            <label key={f.key}>
              {f.key}
              {f.required && " *"}
              <CustomInput
                field={f}
                value={draft.custom[f.key] ?? ""}
                images={product?.images ?? []}
                onChange={(value) => update({ custom: { ...draft.custom, [f.key]: f.type === "image" && value !== "" ? Number(value) : value } })}
              />
            </label>
          ))}
        </fieldset>
      )}

      <fieldset>
        <legend>{t("catalog.seo")}</legend>
        <label>
          {t("catalog.seo.title")}
          <input maxLength={200} value={draft.seo_title} onInput={(e) => update({ seo_title: e.currentTarget.value })} />
        </label>
        <label>
          {t("catalog.seo.description")}
          <textarea maxLength={500} value={draft.seo_description} onInput={(e) => update({ seo_description: e.currentTarget.value })} />
        </label>
      </fieldset>

      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">{t("catalog.saved")}</p>}
      <div class="actions">
        <button type="submit" class="btn-primary">{t("catalog.save")}</button>
        <button type="button" onClick={onBack}>{t("catalog.back")}</button>
        {product && product.status !== "archived" && <button type="button" class="btn-danger" onClick={archive}>{t("catalog.archive")}</button>}
      </div>

      {product && (
        <ProductImages productId={product.id} images={product.images} variants={product.variants} onChange={() => loadProduct(product.id)} />
      )}
    </form>
  );
}

function CustomInput({ field, value, images, onChange }: {
  field: FieldDef;
  value: string | number | boolean;
  images: Image[];
  onChange: (value: string) => void;
}) {
  const text = String(value);
  if (field.type === "image") {
    return (
      <select value={text} onChange={(e) => onChange(e.currentTarget.value)}>
        <option value="" />
        {images.map((img) => (
          <option key={img.id} value={img.id}>{img.alt || `#${img.id}`}</option>
        ))}
      </select>
    );
  }
  if (field.type === "select") {
    return (
      <select value={text} onChange={(e) => onChange(e.currentTarget.value)}>
        <option value="" />
        {field.options?.map((o) => (
          <option key={o} value={o}>{o}</option>
        ))}
      </select>
    );
  }
  if (field.type === "textarea") return <textarea value={text} onInput={(e) => onChange(e.currentTarget.value)} />;
  return <input type={field.type === "color" ? "color" : "text"} value={text} onInput={(e) => onChange(e.currentTarget.value)} />;
}

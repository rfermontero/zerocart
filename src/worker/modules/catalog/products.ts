import { getSetting } from "../../lib/settings";
import { customFields, fail, int, isObject, oneOf, optText, options, slug, text, type FieldDef } from "./validate";

const STATUSES = ["draft", "active", "archived"] as const;
const KINDS = ["simple", "bundle"] as const;
// shortcut: one statement per variant in one batch, D1 counts each statement against 50 queries per invocation; chunk when bundles need more
const MAX_VARIANTS = 30;
const MAX_CATEGORIES = 50;
const MAX_COMPONENTS = 20;

export type VariantInput = {
  id?: number;
  sku: string | null;
  options: Record<string, string>;
  price_cents: number;
  stock: number | null;
};

export type ComponentInput = { variant_id: number; quantity: number };

export type ProductInput = {
  slug: string;
  name: string;
  description: string | null;
  status: (typeof STATUSES)[number];
  kind: (typeof KINDS)[number];
  vat_rate_bp: number;
  min_age: number | null;
  custom: Record<string, string | number | boolean>;
  image_ids: number[];
  seo_title: string | null;
  seo_description: string | null;
  category_ids: number[];
  variants: VariantInput[];
  components: ComponentInput[];
};

export async function productFieldSchema(db: D1Database): Promise<FieldDef[] | null> {
  const schema = await getSetting<unknown>(db, "theme.product_fields", null);
  return Array.isArray(schema) ? (schema as FieldDef[]) : null;
}

export function parseProduct(body: unknown, schema: FieldDef[] | null): ProductInput {
  if (!isObject(body)) fail("body must be an object");
  const { variants, category_ids: categoryIds = [] } = body;
  const custom = customFields(body.custom, schema);
  if (!Array.isArray(variants) || variants.length < 1 || variants.length > MAX_VARIANTS) {
    fail(`variants must have 1 to ${MAX_VARIANTS} items`);
  }
  if (!Array.isArray(categoryIds) || categoryIds.length > MAX_CATEGORIES) fail(`category_ids must have at most ${MAX_CATEGORIES} items`);
  const kind = body.kind == null ? "simple" : oneOf(body.kind, "kind", KINDS);
  const components = parseComponents(body.components);
  if (kind === "bundle" && (variants.length !== 1 || components.length === 0)) fail("a bundle needs exactly one variant and at least one component");
  if (kind === "simple" && components.length > 0) fail("only bundles can have components");
  return {
    slug: slug(body.slug),
    name: text(body.name, "name", 200),
    description: optText(body.description, "description", 10000),
    status: oneOf(body.status, "status", STATUSES),
    kind,
    vat_rate_bp: int(body.vat_rate_bp, "vat_rate_bp", 0, 10000),
    min_age: body.min_age == null ? null : int(body.min_age, "min_age", 0, 99),
    custom,
    image_ids: (schema ?? []).flatMap((f) => (f.type === "image" && custom[f.key] !== undefined ? [custom[f.key] as number] : [])),
    seo_title: optText(body.seo_title, "seo_title", 200),
    seo_description: optText(body.seo_description, "seo_description", 500),
    category_ids: [...new Set(categoryIds.map((id) => int(id, "category_ids", 1, Number.MAX_SAFE_INTEGER)))],
    variants: variants.map(parseVariant),
    components,
  };
}

function parseComponents(input: unknown): ComponentInput[] {
  if (input == null) return [];
  if (!Array.isArray(input) || input.length > MAX_COMPONENTS) fail(`components must have at most ${MAX_COMPONENTS} items`);
  const components = input.map((c) => {
    if (!isObject(c)) fail("components must be objects");
    return { variant_id: int(c.variant_id, "component variant_id", 1, Number.MAX_SAFE_INTEGER), quantity: int(c.quantity, "component quantity", 1, 99) };
  });
  if (new Set(components.map((c) => c.variant_id)).size !== components.length) fail("a component can appear only once");
  return components;
}

function parseVariant(v: unknown): VariantInput {
  if (!isObject(v)) fail("variants must be objects");
  return {
    id: v.id == null ? undefined : int(v.id, "variant id", 1, Number.MAX_SAFE_INTEGER),
    sku: optText(v.sku, "sku", 64),
    options: options(v.options),
    price_cents: int(v.price_cents, "price_cents", 0, Number.MAX_SAFE_INTEGER),
    stock: v.stock == null ? null : int(v.stock, "stock", 0, Number.MAX_SAFE_INTEGER),
  };
}

// Writes the product, its category links and its variants in one batch. Returns null when the product does not exist.
export async function saveProduct(db: D1Database, id: number | null, p: ProductInput, extra: D1PreparedStatement[] = []): Promise<number | null> {
  if (id !== null && !(await db.prepare("SELECT 1 FROM products WHERE id = ?").bind(id).first())) return null;
  if (await countIn(db, "categories", p.category_ids) !== p.category_ids.length) fail("category_ids contains an unknown category");
  if (await countIn(db, "images", [...new Set(p.image_ids)]) !== new Set(p.image_ids).size) fail("a custom image field points to an unknown image");
  if (p.components.length) {
    const ids = p.components.map((c) => c.variant_id);
    const row = await db
      .prepare("SELECT COUNT(*) AS n FROM variants v JOIN products p ON p.id = v.product_id WHERE p.kind = 'simple' AND v.id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(ids))
      .first<{ n: number }>();
    if (row?.n !== ids.length) fail("components must be variants of simple products");
  }
  if (p.kind === "bundle" && id !== null && (await db.prepare("SELECT 1 FROM bundle_items bi JOIN variants v ON v.id = bi.component_variant_id WHERE v.product_id = ?").bind(id).first())) {
    fail("a product used as a component cannot become a bundle");
  }

  const keptIds = p.variants.flatMap((v) => (v.id !== undefined && id !== null ? [v.id] : []));
  if (id !== null && keptIds.length) {
    const owned = await db.prepare("SELECT id FROM variants WHERE product_id = ?").bind(id).all<{ id: number }>();
    const ownedIds = new Set(owned.results.map((r) => r.id));
    if (keptIds.some((v) => !ownedIds.has(v))) fail("variant id does not belong to this product");
  }

  async function countIn(db: D1Database, table: "categories" | "images", ids: number[]): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(ids))
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// A new product is referenced by its unique slug: the insert runs first in the batch, and last_insert_rowid() would point at the wrong row after the other inserts.
  const now = Date.now();
  const pre = id === null ? [p.slug] : [id];
  const pid = id === null ? "(SELECT id FROM products WHERE slug = ?)" : "?";
  const product = [p.slug, p.name, p.description, p.status, p.kind, p.vat_rate_bp, p.min_age, JSON.stringify(p.custom), p.seo_title, p.seo_description];
  const stmts: D1PreparedStatement[] = [];
  if (id === null) {
    stmts.push(
      db
        .prepare("INSERT INTO products (slug, name, description, status, kind, vat_rate_bp, min_age, custom, seo_title, seo_description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(...product, now, now),
    );
  } else {
    stmts.push(
      db
        .prepare("UPDATE products SET slug = ?, name = ?, description = ?, status = ?, kind = ?, vat_rate_bp = ?, min_age = ?, custom = ?, seo_title = ?, seo_description = ?, updated_at = ? WHERE id = ?")
        .bind(...product, now, id),
      db.prepare("DELETE FROM product_categories WHERE product_id = ?").bind(id),
      db.prepare("DELETE FROM variants WHERE product_id = ? AND id NOT IN (SELECT value FROM json_each(?))").bind(id, JSON.stringify(keptIds)),
    );
  }
  stmts.push(
    db.prepare(`INSERT INTO product_categories (product_id, category_id) SELECT ${pid}, value FROM json_each(?)`).bind(...pre, JSON.stringify(p.category_ids)),
  );
  p.variants.forEach((v, position) => {
    const row = [v.sku, JSON.stringify(v.options), v.price_cents, v.stock, position];
    if (id !== null && v.id !== undefined) {
      stmts.push(db.prepare("UPDATE variants SET sku = ?, options = ?, price_cents = ?, stock = ?, position = ? WHERE id = ? AND product_id = ?").bind(...row, v.id, id));
    } else {
      stmts.push(db.prepare(`INSERT INTO variants (product_id, sku, options, price_cents, stock, position) VALUES (${pid}, ?, ?, ?, ?, ?)`).bind(...pre, ...row));
    }
  });
  // Bundles have exactly one variant, so the subquery picks it; the components are replaced as a set.
  if (id !== null) stmts.push(db.prepare("DELETE FROM bundle_items WHERE bundle_variant_id IN (SELECT id FROM variants WHERE product_id = ?)").bind(id));
  stmts.push(
    db
      .prepare(
        `INSERT INTO bundle_items (bundle_variant_id, component_variant_id, quantity)
         SELECT (SELECT id FROM variants WHERE product_id = ${pid}), json_extract(value, '$.variant_id'), json_extract(value, '$.quantity') FROM json_each(?)`,
      )
      .bind(...pre, JSON.stringify(p.components)),
  );

  const results = await db.batch([...stmts, ...extra]);
  return id ?? (results[0].meta.last_row_id as number);
}

type Row = Record<string, unknown>;

export async function readProduct(db: D1Database, id: number): Promise<Row | null> {
  const [product, variants, categories, images, components] = await db.batch([
    db
      .prepare("SELECT id, slug, name, description, status, kind, vat_rate_bp, min_age, custom, seo_title, seo_description, created_at, updated_at FROM products WHERE id = ?")
      .bind(id),
    db.prepare("SELECT id, sku, options, price_cents, stock FROM variants WHERE product_id = ? ORDER BY position, id").bind(id),
    db.prepare("SELECT category_id FROM product_categories WHERE product_id = ? ORDER BY category_id").bind(id),
    db
      .prepare(
        "SELECT id, alt, position, variant_id, (SELECT json_group_array(kind) FROM image_files f WHERE f.image_id = images.id) AS kinds FROM images WHERE product_id = ? ORDER BY position, id",
      )
      .bind(id),
    db
      .prepare("SELECT bi.component_variant_id AS variant_id, bi.quantity FROM bundle_items bi JOIN variants v ON v.id = bi.bundle_variant_id WHERE v.product_id = ? ORDER BY bi.component_variant_id")
      .bind(id),
  ]);
  const row = product.results[0] as Row | undefined;
  if (!row) return null;
  return {
    ...row,
    custom: JSON.parse(row.custom as string),
    category_ids: (categories.results as { category_id: number }[]).map((c) => c.category_id),
    variants: (variants.results as Row[]).map((v) => ({ ...v, options: JSON.parse(v.options as string) })),
    images: (images.results as Row[]).map((i) => ({ ...i, kinds: JSON.parse(i.kinds as string) })),
    components: components.results,
  };
}

export async function listProducts(db: D1Database): Promise<Row[]> {
  const { results } = await db
    .prepare("SELECT p.id, p.slug, p.name, p.status, p.kind, (SELECT MIN(price_cents) FROM variants v WHERE v.product_id = p.id) AS price_cents FROM products p ORDER BY p.id")
    .all();
  return results;
}

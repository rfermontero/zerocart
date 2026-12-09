import { getSetting } from "../../lib/settings";
import { customFields, fail, int, isObject, oneOf, optText, options, slug, text, type FieldDef } from "./validate";

const STATUSES = ["draft", "active", "archived"] as const;
const KINDS = ["simple", "bundle"] as const;
// shortcut: one statement per variant in one batch, D1 counts each statement against 50 queries per invocation; chunk when bundles need more
const MAX_VARIANTS = 30;
const MAX_CATEGORIES = 50;

export type VariantInput = {
  id?: number;
  sku: string | null;
  options: Record<string, string>;
  price_cents: number;
  stock: number | null;
};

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
  return {
    slug: slug(body.slug),
    name: text(body.name, "name", 200),
    description: optText(body.description, "description", 10000),
    status: oneOf(body.status, "status", STATUSES),
    kind: body.kind == null ? "simple" : oneOf(body.kind, "kind", KINDS),
    vat_rate_bp: int(body.vat_rate_bp, "vat_rate_bp", 0, 10000),
    min_age: body.min_age == null ? null : int(body.min_age, "min_age", 0, 99),
    custom,
    image_ids: (schema ?? []).flatMap((f) => (f.type === "image" && custom[f.key] !== undefined ? [custom[f.key] as number] : [])),
    seo_title: optText(body.seo_title, "seo_title", 200),
    seo_description: optText(body.seo_description, "seo_description", 500),
    category_ids: [...new Set(categoryIds.map((id) => int(id, "category_ids", 1, Number.MAX_SAFE_INTEGER)))],
    variants: variants.map(parseVariant),
  };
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

  const results = await db.batch([...stmts, ...extra]);
  return id ?? (results[0].meta.last_row_id as number);
}

type Row = Record<string, unknown>;

export async function readProduct(db: D1Database, id: number): Promise<Row | null> {
  const [product, variants, categories, images] = await db.batch([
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
  ]);
  const row = product.results[0] as Row | undefined;
  if (!row) return null;
  return {
    ...row,
    custom: JSON.parse(row.custom as string),
    category_ids: (categories.results as { category_id: number }[]).map((c) => c.category_id),
    variants: (variants.results as Row[]).map((v) => ({ ...v, options: JSON.parse(v.options as string) })),
    images: (images.results as Row[]).map((i) => ({ ...i, kinds: JSON.parse(i.kinds as string) })),
  };
}

export async function listProducts(db: D1Database): Promise<Row[]> {
  const { results } = await db
    .prepare("SELECT p.id, p.slug, p.name, p.status, p.kind, (SELECT MIN(price_cents) FROM variants v WHERE v.product_id = p.id) AS price_cents FROM products p ORDER BY p.id")
    .all();
  return results;
}

import { Hono } from "hono";
import type { AppEnv } from "../../env";
import { requireAdmin } from "../../lib/require-admin";
import { claimUrl, currentRoutes, movedRedirects, routeUrl } from "../pages/urls";
import { listProducts, parseProduct, productFieldSchema, readProduct, saveProduct } from "./products";
import { type FileMeta, sniffMime, storageFor } from "./storage";
import { fail, int, InvalidInput, isObject, optText, slug, text } from "./validate";

const catalog = new Hono<AppEnv>();
const MAX_ID = Number.MAX_SAFE_INTEGER;
const CATEGORY_COLUMNS = "id, slug, name, description, parent_id, position, seo_title, seo_description";
const IMAGE_MIME: Record<string, string[]> = { original: ["image/png", "image/jpeg", "image/webp"] };

catalog.use("*", requireAdmin);

catalog.onError((err, c) => {
  if (err instanceof InvalidInput) return c.json({ error: err.message }, 422);
  if (err instanceof SyntaxError) return c.json({ error: "invalid JSON" }, 400);
  const unique = /UNIQUE constraint failed: \w+\.(\w+)/.exec(err.message);
  if (unique) return c.json({ error: "conflict", field: unique[1] }, 409);
  if (err.message.includes("FOREIGN KEY constraint failed")) return c.json({ error: "conflict" }, 409);
  console.error(err);
  return c.json({ error: "internal error" }, 500);
});

catalog.get("/storage", (c) => c.json({ driver: storageFor(c.env).driver }));

catalog.get("/product-fields", async (c) => c.json((await productFieldSchema(c.env.DB)) ?? []));

// Simple variants a bundle can contain, for the bundle editor.
catalog.get("/components", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT v.id AS variant_id, p.name, v.options, v.stock FROM variants v JOIN products p ON p.id = v.product_id WHERE p.kind = 'simple' AND p.status <> 'archived' ORDER BY p.name, v.position, v.id",
  ).all<{ variant_id: number; name: string; options: string; stock: number | null }>();
  return c.json(results.map((r) => ({ ...r, options: JSON.parse(r.options) })));
});

catalog.get("/categories", async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT ${CATEGORY_COLUMNS} FROM categories ORDER BY position, id`).all();
  return c.json(results);
});

async function categoryInput(db: D1Database, body: unknown, selfId: number | null) {
  if (!isObject(body)) fail("body must be an object");
  const parentId = body.parent_id == null ? null : int(body.parent_id, "parent_id", 1, MAX_ID);
  if (parentId !== null) {
    const { results } = await db.prepare("SELECT id, parent_id FROM categories").all<{ id: number; parent_id: number | null }>();
    const parents = new Map(results.map((r) => [r.id, r.parent_id]));
    if (!parents.has(parentId)) fail("parent_id does not exist");
    for (let ancestor: number | null | undefined = parentId; ancestor != null; ancestor = parents.get(ancestor)) {
      if (ancestor === selfId) fail("a category cannot be its own ancestor");
    }
  }
  return {
    slug: slug(body.slug),
    name: text(body.name, "name", 200),
    description: optText(body.description, "description", 2000),
    parent_id: parentId,
    position: body.position == null ? 0 : int(body.position, "position", 0, 1_000_000),
    seo_title: optText(body.seo_title, "seo_title", 200),
    seo_description: optText(body.seo_description, "seo_description", 500),
  };
}

catalog.post("/categories", async (c) => {
  const db = c.env.DB;
  const input = await categoryInput(db, await c.req.json<unknown>(), null);
  const stmts = await claimUrl(db, routeUrl((await currentRoutes(db)).category, input.slug));
  stmts.push(
    db
      .prepare(
        `INSERT INTO categories (slug, name, description, parent_id, position, seo_title, seo_description) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING ${CATEGORY_COLUMNS}`,
      )
      .bind(input.slug, input.name, input.description, input.parent_id, input.position, input.seo_title, input.seo_description),
  );
  return c.json((await db.batch(stmts)).at(-1)!.results[0], 201);
});

catalog.put("/categories/:id{[0-9]+}", async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param("id"));
  const input = await categoryInput(db, await c.req.json<unknown>(), id);
  const old = await db.prepare("SELECT slug FROM categories WHERE id = ?").bind(id).first<{ slug: string }>();
  const stmts: D1PreparedStatement[] = [];
  if (old && old.slug !== input.slug) {
    const { category: pattern } = await currentRoutes(db);
    const url = routeUrl(pattern, input.slug);
    stmts.push(...(await claimUrl(db, url)), ...movedRedirects(db, routeUrl(pattern, old.slug), url));
  }
  stmts.push(
    db
      .prepare(
        `UPDATE categories SET slug = ?, name = ?, description = ?, parent_id = ?, position = ?, seo_title = ?, seo_description = ? WHERE id = ? RETURNING ${CATEGORY_COLUMNS}`,
      )
      .bind(input.slug, input.name, input.description, input.parent_id, input.position, input.seo_title, input.seo_description, id),
  );
  const row = (await db.batch(stmts)).at(-1)!.results[0];
  return row ? c.json(row) : c.json({ error: "not found" }, 404);
});

catalog.delete("/categories/:id{[0-9]+}", async (c) => {
  const id = Number(c.req.param("id"));
  const [, deleted] = await c.env.DB.batch([
    c.env.DB.prepare("UPDATE categories SET parent_id = NULL WHERE parent_id = ?").bind(id),
    c.env.DB.prepare("DELETE FROM categories WHERE id = ?").bind(id),
  ]);
  return deleted.meta.changes ? c.json({ id }) : c.json({ error: "not found" }, 404);
});

catalog.get("/products", async (c) => c.json(await listProducts(c.env.DB)));

catalog.post("/products", async (c) => {
  const db = c.env.DB;
  const input = parseProduct(await c.req.json<unknown>(), await productFieldSchema(db));
  // A live product takes its URL: a redirect left there by an earlier move is dropped.
  const extra = input.status === "active" ? await claimUrl(db, routeUrl((await currentRoutes(db)).product, input.slug)) : [];
  const id = (await saveProduct(db, null, input, extra)) as number;
  return c.json(await readProduct(c.env.DB, id), 201);
});

catalog.get("/products/:id{[0-9]+}", async (c) => {
  const product = await readProduct(c.env.DB, Number(c.req.param("id")));
  return product ? c.json(product) : c.json({ error: "not found" }, 404);
});

catalog.put("/products/:id{[0-9]+}", async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param("id"));
  const input = parseProduct(await c.req.json<unknown>(), await productFieldSchema(db));
  const old = await db.prepare("SELECT slug, status FROM products WHERE id = ?").bind(id).first<{ slug: string; status: string }>();
  const { product: pattern } = await currentRoutes(db);
  const url = routeUrl(pattern, input.slug);
  // Only a live product has a URL to keep working: the old one redirects to the new one.
  const extra: D1PreparedStatement[] = [];
  if (input.status === "active" && (old?.status !== "active" || old.slug !== input.slug)) extra.push(...(await claimUrl(db, url)));
  if (old?.status === "active" && old.slug !== input.slug) extra.push(...movedRedirects(db, routeUrl(pattern, old.slug), url));
  if ((await saveProduct(db, id, input, extra)) === null) return c.json({ error: "not found" }, 404);
  return c.json(await readProduct(db, id));
});

// Deleting archives: order lines keep their snapshot, the product just leaves the storefront.
catalog.delete("/products/:id{[0-9]+}", async (c) => {
  const id = Number(c.req.param("id"));
  const result = await c.env.DB.prepare("UPDATE products SET status = 'archived', updated_at = ? WHERE id = ?").bind(Date.now(), id).run();
  if (!result.meta.changes) return c.json({ error: "not found" }, 404);
  return c.json(await readProduct(c.env.DB, id));
});

async function imageFields(db: D1Database, productId: number | null, body: unknown) {
  if (!isObject(body)) fail("body must be an object");
  const variantId = body.variant_id == null ? null : int(body.variant_id, "variant_id", 1, MAX_ID);
  if (variantId !== null && !(await db.prepare("SELECT 1 FROM variants WHERE id = ? AND product_id = ?").bind(variantId, productId).first())) {
    fail("variant_id does not belong to this product");
  }
  return { alt: optText(body.alt, "alt", 500), variantId };
}

catalog.post("/products/:id{[0-9]+}/images", async (c) => {
  const productId = Number(c.req.param("id"));
  const { alt, variantId } = await imageFields(c.env.DB, productId, await c.req.json<unknown>());
  const row = await c.env.DB
    .prepare(
      "INSERT INTO images (product_id, alt, variant_id, position) SELECT ?, ?, ?, (SELECT COALESCE(MAX(position) + 1, 0) FROM images WHERE product_id = ?) WHERE EXISTS (SELECT 1 FROM products WHERE id = ?) RETURNING id, alt, position, variant_id",
    )
    .bind(productId, alt, variantId, productId, productId)
    .first();
  return row ? c.json(row, 201) : c.json({ error: "not found" }, 404);
});

catalog.put("/images/:id{[0-9]+}", async (c) => {
  const id = Number(c.req.param("id"));
  const image = await c.env.DB.prepare("SELECT product_id FROM images WHERE id = ?").bind(id).first<{ product_id: number | null }>();
  if (!image) return c.json({ error: "not found" }, 404);
  const body = await c.req.json<unknown>();
  const { alt, variantId } = await imageFields(c.env.DB, image.product_id, body);
  const position = int((body as Record<string, unknown>).position, "position", 0, 1_000_000);
  const row = await c.env.DB
    .prepare("UPDATE images SET alt = ?, position = ?, variant_id = ? WHERE id = ? RETURNING id, alt, position, variant_id")
    .bind(alt, position, variantId, id)
    .first();
  return c.json(row);
});

catalog.delete("/images/:id{[0-9]+}", async (c) => {
  const id = Number(c.req.param("id"));
  const result = await c.env.DB.prepare("DELETE FROM images WHERE id = ?").bind(id).run();
  if (!result.meta.changes) return c.json({ error: "not found" }, 404);
  await storageFor(c.env).delete(id);
  return c.json({ id });
});

catalog.put("/images/:id{[0-9]+}/files/:kind{original|w480|w960|w1600}", async (c) => {
  const id = Number(c.req.param("id"));
  const kind = c.req.param("kind");
  if (!(await c.env.DB.prepare("SELECT 1 FROM images WHERE id = ?").bind(id).first())) return c.json({ error: "not found" }, 404);
  const storage = storageFor(c.env);
  if (kind === "original" && storage.driver !== "r2") fail("the original is only stored with R2");
  const width = int(Number(c.req.query("width")), "width", 1, 10000);
  const height = int(Number(c.req.query("height")), "height", 1, 10000);
  const mime = (c.req.header("content-type") ?? "").split(";")[0].trim();
  if (!(IMAGE_MIME[kind] ?? ["image/webp"]).includes(mime)) return c.json({ error: "unsupported media type" }, 415);
  const declared = c.req.header("content-length");
  if (declared === undefined) return c.json({ error: "content-length required" }, 411);
  if (Number(declared) > storage.maxBytes) return c.json({ error: "file too large" }, 413);
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength > storage.maxBytes) return c.json({ error: "file too large" }, 413);
  if (sniffMime(new Uint8Array(bytes)) !== mime) return c.json({ error: "file content does not match its type" }, 415);
  const meta: FileMeta = {
    mime,
    width,
    height,
    sha256: [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join(""),
  };
  await storage.put(id, kind, meta, bytes);
  return c.json({ id, kind, ...meta });
});

catalog.get("/images/:id{[0-9]+}/files/:kind{original|w480|w960|w1600}", async (c) => {
  const file = await storageFor(c.env).get(Number(c.req.param("id")), c.req.param("kind"));
  if (!file) return c.json({ error: "not found" }, 404);
  return c.body(file.bytes, 200, { "content-type": file.mime, "x-content-type-options": "nosniff", "cache-control": "private, no-cache" });
});

export default catalog;

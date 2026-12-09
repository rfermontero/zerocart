import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { parseSchema, parseThemeValues, InvalidInput, type ThemeSchema } from "../../../build/theme-schema";
import type { AppEnv } from "../../env";
import { requireAdmin } from "../../lib/require-admin";
import { getSetting, setSetting } from "../../lib/settings";

// Settings whose values never leave the Worker through the export.
const SECRET_SETTING = /secret|key|token|password|cipher|encrypt|webhook/i;
const BODY_LIMIT = bodyLimit({ maxSize: 256 * 1024 });

const digest = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

const buildToken = createMiddleware<AppEnv>(async (c, next) => {
  const expected = c.env.BUILD_TOKEN;
  if (!expected) return c.notFound();
  const given = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!crypto.subtle.timingSafeEqual(await digest(given), await digest(expected))) return c.json({ error: "unauthorized" }, 401);
  await next();
});

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  return c.req.json().catch(() => {
    throw new InvalidInput("body must be JSON");
  });
}

const build = new Hono<AppEnv>();

build.onError((error, c) => {
  if (error instanceof InvalidInput) return c.json({ error: error.message }, 400);
  console.error(error);
  return c.json({ error: "internal" }, 500);
});

build.get("/export", buildToken, async (c) => {
  const [settings, categories, productCategories, products, variants, images, imageFiles, pages, redirects] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT key, value FROM settings"),
    c.env.DB.prepare("SELECT id, slug, name, description, parent_id, position, seo_title, seo_description FROM categories"),
    c.env.DB.prepare(
      "SELECT pc.product_id, pc.category_id FROM product_categories pc JOIN products p ON p.id = pc.product_id WHERE p.status = 'active'",
    ),
    c.env.DB.prepare(
      "SELECT id, slug, name, description, kind, vat_rate_bp, min_age, custom, seo_title, seo_description FROM products WHERE status = 'active' ORDER BY name, id",
    ),
    c.env.DB.prepare(
      "SELECT v.id, v.product_id, v.sku, v.options, v.price_cents, v.stock, v.position FROM variants v JOIN products p ON p.id = v.product_id WHERE p.status = 'active' ORDER BY v.position, v.id",
    ),
    c.env.DB.prepare(
      "SELECT i.id, i.product_id, i.variant_id, i.alt, i.position FROM images i JOIN products p ON p.id = i.product_id WHERE p.status = 'active' ORDER BY i.position, i.id",
    ),
    c.env.DB.prepare(
      "SELECT f.image_id, f.kind, f.mime, f.width, f.height, f.sha256 FROM image_files f JOIN images i ON i.id = f.image_id JOIN products p ON p.id = i.product_id WHERE p.status = 'active'",
    ),
    c.env.DB.prepare(
      "SELECT slug, title, body_md, template, seo_title, seo_description FROM pages WHERE status = 'published' ORDER BY slug",
    ),
    c.env.DB.prepare("SELECT from_path, to_path FROM redirects ORDER BY from_path"),
  ]);
  const rows = <T>(result: { results: unknown[] }) => result.results as T[];
  const parseJson = <T extends { custom?: string; options?: string }>(rowsIn: T[]) =>
    rowsIn.map((r) => ({
      ...r,
      ...(r.custom !== undefined && { custom: JSON.parse(r.custom) }),
      ...(r.options !== undefined && { options: JSON.parse(r.options) }),
    }));
  const payload = {
    settings: Object.fromEntries(
      rows<{ key: string; value: string }>(settings)
        .filter((r) => !SECRET_SETTING.test(r.key))
        .map((r) => [r.key, JSON.parse(r.value)]),
    ),
    categories: rows(categories),
    product_categories: rows(productCategories),
    products: parseJson(rows(products)),
    variants: parseJson(rows(variants)),
    images: rows(images),
    image_files: rows(imageFiles),
    pages: rows(pages),
    redirects: rows(redirects),
  };
  return c.json(payload, 200, { "cache-control": "no-store" });
});

build.get("/export/images/:id/:kind", buildToken, async (c) => {
  const { id, kind } = c.req.param();
  if (!/^\d+$/.test(id) || !/^[a-z0-9]+$/.test(kind)) return c.json({ error: "invalid image" }, 400);
  const file = await c.env.DB.prepare("SELECT mime, bytes FROM image_files WHERE image_id = ? AND kind = ?")
    .bind(Number(id), kind)
    .first<{ mime: string; bytes: ArrayBuffer | null }>();
  if (!file) return c.notFound();
  const headers = { "content-type": file.mime, "cache-control": "no-store" };
  if (c.env.IMAGES) {
    const object = await c.env.IMAGES.get(`images/${id}/${kind}`);
    return object ? new Response(object.body, { headers }) : c.notFound();
  }
  return file.bytes ? new Response(file.bytes, { headers }) : c.notFound();
});

build.post("/theme-schema", buildToken, BODY_LIMIT, async (c) => {
  const schema = parseSchema(await readJson(c));
  await setSetting(c.env.DB, "theme.schema", { settings: schema.settings, sections: schema.sections });
  await setSetting(c.env.DB, "theme.product_fields", schema.product_fields);
  return c.json({ ok: true });
});

build.get("/theme", requireAdmin, async (c) => {
  const db = c.env.DB;
  return c.json({
    schema: await getSetting<Partial<ThemeSchema> | null>(db, "theme.schema", null),
    product_fields: await getSetting(db, "theme.product_fields", []),
    settings: await getSetting(db, "theme.settings", {}),
    home_sections: await getSetting(db, "theme.home_sections", []),
  });
});

build.put("/theme-settings", requireAdmin, BODY_LIMIT, async (c) => {
  const schema = await getSetting<Partial<ThemeSchema> | null>(c.env.DB, "theme.schema", null);
  if (!schema) return c.json({ error: "the theme has not been built yet" }, 409);
  const values = parseThemeValues(parseSchema(schema), await readJson(c));
  await setSetting(c.env.DB, "theme.settings", values.settings);
  await setSetting(c.env.DB, "theme.home_sections", values.home_sections);
  return c.json({ ok: true });
});

build.get("/status", requireAdmin, async (c) => {
  return c.json({
    configured: Boolean(c.env.DEPLOY_HOOK_URL),
    last_publish: await getSetting(c.env.DB, "build.last_publish", null),
  });
});

build.post("/publish", requireAdmin, async (c) => {
  if (!c.env.DEPLOY_HOOK_URL) return c.json({ error: "DEPLOY_HOOK_URL is not set" }, 409);
  const res = await fetch(c.env.DEPLOY_HOOK_URL, { method: "POST" });
  if (!res.ok) return c.json({ error: "the deploy hook failed", status: res.status }, 502);
  const last = { requested_at: Date.now(), by: c.var.admin.email };
  await setSetting(c.env.DB, "build.last_publish", last);
  return c.json(last, 202);
});

export default build;

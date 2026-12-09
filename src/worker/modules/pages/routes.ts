import { Hono } from "hono";
import type { AppEnv } from "../../env";
import { DEFAULT_ROUTES } from "../../../shared/routes";
import { requireAdmin } from "../../lib/require-admin";
import { getSetting, setSetting } from "../../lib/settings";
import { fail, InvalidInput, isObject, oneOf, optText, slug, text } from "../catalog/validate";
import { LEGAL_PAGES, REVIEW_NOTE, fillLegal } from "./legal";
import { parseMenus } from "./menus";
import { parseHours, parseRoutes, parseStore } from "./store";
import { claimUrl, currentRoutes, liveUrls, movedRedirects, parseRedirect, reservedSlugs, routeUrl } from "./urls";

const PAGE_COLUMNS = "id, slug, title, body_md, template, status, seo_title, seo_description, updated_at";
const MAX_BODY_BYTES = 100 * 1024;

export function parsePage(body: unknown, reserved: Set<string>, current?: string) {
  if (!isObject(body)) fail("body must be an object");
  const pageSlug = slug(body.slug);
  if (reserved.has(pageSlug) && pageSlug !== current) fail(`slug ${pageSlug} is reserved`);
  if (typeof body.body_md !== "string" && body.body_md != null) fail("body_md must be a string");
  const bodyMd = body.body_md ?? "";
  if (new TextEncoder().encode(bodyMd).length > MAX_BODY_BYTES) fail("body_md must be at most 100 KB");
  const template = optText(body.template, "template", 40);
  if (template !== null && !/^[a-z0-9_-]+$/.test(template)) fail("template must be lowercase letters, digits, dashes or underscores");
  return {
    slug: pageSlug,
    title: text(body.title, "title", 200),
    body_md: bodyMd,
    template,
    status: oneOf(body.status, "status", ["draft", "published"] as const),
    seo_title: optText(body.seo_title, "seo_title", 200),
    seo_description: optText(body.seo_description, "seo_description", 500),
  };
}

// A route may not claim a URL an existing page already has. Changing the pattern does not move the pages (see DESIGN.md).
async function assertRoutesFreeOfPages(db: D1Database, routes: Record<string, string>): Promise<void> {
  const { results } = await db.prepare("SELECT slug FROM pages").all<{ slug: string }>();
  for (const [name, pattern] of Object.entries(routes)) {
    if (name === "page") continue;
    const matches = new RegExp(`^${pattern.replace(/:slug/g, "[^/]+")}$`);
    const taken = results.find((p) => matches.test(routeUrl(routes.page, p.slug)));
    if (taken) fail(`${name} would take the URL of page ${taken.slug}`);
  }
}

const pages = new Hono<AppEnv>();
pages.use("*", requireAdmin);

pages.onError((err, c) => {
  if (err instanceof InvalidInput) return c.json({ error: err.message }, 422);
  if (err instanceof SyntaxError) return c.json({ error: "invalid JSON" }, 400);
  const unique = /UNIQUE constraint failed: \w+\.(\w+)/.exec(err.message);
  if (unique) return c.json({ error: "conflict", field: unique[1] }, 409);
  console.error(err);
  return c.json({ error: "internal error" }, 500);
});

pages.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT ${PAGE_COLUMNS} FROM pages ORDER BY slug`).all();
  return c.json(results);
});

pages.post("/", async (c) => {
  const db = c.env.DB;
  const routes = await currentRoutes(db);
  const input = parsePage(await c.req.json<unknown>(), reservedSlugs(routes));
  const stmts = input.status === "published" ? await claimUrl(db, routeUrl(routes.page, input.slug)) : [];
  stmts.push(
    db
      .prepare(
        `INSERT INTO pages (slug, title, body_md, template, status, seo_title, seo_description, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${PAGE_COLUMNS}`,
      )
      .bind(input.slug, input.title, input.body_md, input.template, input.status, input.seo_title, input.seo_description, Date.now()),
  );
  return c.json((await db.batch(stmts)).at(-1)!.results[0], 201);
});

pages.put("/:id{[0-9]+}", async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param("id"));
  const routes = await currentRoutes(db);
  const old = await db.prepare("SELECT slug, status FROM pages WHERE id = ?").bind(id).first<{ slug: string; status: string }>();
  if (!old) return c.json({ error: "not found" }, 404);
  const input = parsePage(await c.req.json<unknown>(), reservedSlugs(routes), old.slug);
  const url = routeUrl(routes.page, input.slug);
  const stmts: D1PreparedStatement[] = [];
  if (input.status === "published" && (old.slug !== input.slug || old.status !== "published")) stmts.push(...(await claimUrl(db, url)));
  if (old.status === "published" && old.slug !== input.slug) stmts.push(...movedRedirects(db, routeUrl(routes.page, old.slug), url));
  stmts.push(
    db
      .prepare(`UPDATE pages SET slug = ?, title = ?, body_md = ?, template = ?, status = ?, seo_title = ?, seo_description = ?, updated_at = ? WHERE id = ? RETURNING ${PAGE_COLUMNS}`)
      .bind(input.slug, input.title, input.body_md, input.template, input.status, input.seo_title, input.seo_description, Date.now(), id),
  );
  return c.json((await db.batch(stmts)).at(-1)!.results[0]);
});

// Creates the Spanish legal pages as drafts. Slugs that already exist are skipped, so running it twice is harmless.
pages.post("/seed-legal", async (c) => {
  const db = c.env.DB;
  const store = await getSetting<Record<string, unknown>>(db, "store", {});
  const routes = await currentRoutes(db);
  const reserved = reservedSlugs(routes);
  const taken = new Set((await db.prepare("SELECT slug FROM pages").all<{ slug: string }>()).results.map((r) => r.slug));
  const redirected = new Set((await db.prepare("SELECT from_path FROM redirects").all<{ from_path: string }>()).results.map((r) => r.from_path));
  const created: string[] = [];
  const skipped: string[] = [];
  const stmts: D1PreparedStatement[] = [];
  for (const page of LEGAL_PAGES) {
    if (taken.has(page.slug) || reserved.has(page.slug) || redirected.has(routeUrl(routes.page, page.slug))) {
      skipped.push(page.slug);
      continue;
    }
    created.push(page.slug);
    stmts.push(
      db
        .prepare("INSERT INTO pages (slug, title, body_md, template, status, updated_at) VALUES (?, ?, ?, 'legal', 'draft', ?)")
        .bind(page.slug, page.title, `${REVIEW_NOTE}\n\n${fillLegal(page.body, store)}`, Date.now()),
    );
  }
  if (stmts.length) await db.batch(stmts);
  return c.json({ created, skipped });
});

pages.delete("/:id{[0-9]+}", async (c) => {
  const id = Number(c.req.param("id"));
  const result = await c.env.DB.prepare("DELETE FROM pages WHERE id = ?").bind(id).run();
  return result.meta.changes ? c.json({ id }) : c.json({ error: "not found" }, 404);
});

pages.get("/store", async (c) => {
  const db = c.env.DB;
  return c.json({ store: await getSetting(db, "store", {}), routes: await currentRoutes(db), hours: await getSetting(db, "hours", null) });
});

pages.put("/store", async (c) => {
  const db = c.env.DB;
  const body = await c.req.json<unknown>();
  if (!isObject(body)) fail("body must be an object");
  const store = parseStore(body.store);
  const routes = parseRoutes(body.routes ?? {});
  const hours = parseHours(body.hours ?? null);
  await assertRoutesFreeOfPages(db, { ...DEFAULT_ROUTES, ...routes });
  await setSetting(db, "store", store);
  await setSetting(db, "routes", routes);
  await setSetting(db, "hours", hours);
  return c.json({ store, routes: { ...DEFAULT_ROUTES, ...routes }, hours });
});

pages.get("/menus", async (c) => c.json({ menus: await getSetting(c.env.DB, "menus", {}) }));

pages.put("/menus", async (c) => {
  const body = await c.req.json<unknown>();
  if (!isObject(body)) fail("body must be an object");
  const menus = parseMenus(body.menus);
  await setSetting(c.env.DB, "menus", menus);
  return c.json({ menus });
});

pages.get("/redirects", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT from_path, to_path, source, created_at FROM redirects ORDER BY from_path").all();
  return c.json(results);
});

pages.post("/redirects", async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  if (!isObject(body)) fail("body must be an object");
  const { from, to } = parseRedirect(body);
  if ((await liveUrls(c.env.DB)).has(from)) fail(`${from} is a live page`);
  const row = await c.env.DB
    .prepare("INSERT INTO redirects (from_path, to_path, source, created_at) VALUES (?, ?, 'manual', ?) RETURNING from_path, to_path, source, created_at")
    .bind(from, to, Date.now())
    .first();
  return c.json(row, 201);
});

pages.delete("/redirects", async (c) => {
  const from = c.req.query("from") ?? "";
  const result = await c.env.DB.prepare("DELETE FROM redirects WHERE from_path = ?").bind(from).run();
  return result.meta.changes ? c.json({ from }) : c.json({ error: "not found" }, 404);
});

export default pages;

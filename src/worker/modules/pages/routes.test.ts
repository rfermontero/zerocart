import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../../env";
import { createSession, SESSION_COOKIE } from "../../lib/session";
import { setSetting } from "../../lib/settings";
import pages from "./routes";
import { movedRedirects } from "./urls";

let cookie: string;

beforeEach(async () => {
  await env.DB.prepare("INSERT INTO admins (email, created_at) VALUES (?, ?)").bind("owner@example.com", Date.now()).run();
  cookie = `${SESSION_COOKIE}=${await createSession(env.DB, "owner@example.com")}`;
});

const ORIGIN = "http://localhost";

const call = (method: string, path: string, body?: unknown, e: Env = env) =>
  pages.request(
    path,
    {
      method,
      headers: { cookie, "content-type": "application/json", ...(method === "GET" ? {} : { origin: ORIGIN }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    e,
  );

const json = async <T = any>(res: Response): Promise<T> => (await res.json()) as T;

const page = (overrides: Record<string, unknown> = {}) => ({ slug: "aviso", title: "Aviso legal", body_md: "Texto", status: "published", ...overrides });

describe("pages", () => {
  it("creates a page and lists it with its body", async () => {
    const res = await call("POST", "/", page({ template: "legal", seo_title: "Aviso" }));
    expect(res.status).toBe(201);
    expect(await json(res)).toMatchObject({ slug: "aviso", template: "legal", status: "published", seo_title: "Aviso" });
    expect(await json(await call("GET", "/"))).toEqual([expect.objectContaining({ slug: "aviso", body_md: "Texto" })]);
  });

  it.each([
    ["uppercase", { slug: "Aviso" }],
    ["double dash", { slug: "a--b" }],
    ["reserved admin", { slug: "admin" }],
    ["reserved api", { slug: "api" }],
    ["reserved assets", { slug: "assets" }],
    ["default route products", { slug: "products" }],
    ["default route cart", { slug: "cart" }],
    ["default route checkout", { slug: "checkout" }],
    ["missing title", { title: "" }],
    ["body over 100 KB", { body_md: "x".repeat(100 * 1024 + 1) }],
    ["template with a slash", { template: "legal/x" }],
    ["unknown status", { status: "archived" }],
  ])("rejects a page with %s", async (_, overrides) => {
    expect((await call("POST", "/", page(overrides))).status).toBe(422);
  });

  it("rejects a slug that a configured route uses as its prefix", async () => {
    await setSetting(env.DB, "routes", { page: "/:slug", products: "/tienda" });
    expect((await call("POST", "/", page({ slug: "tienda" }))).status).toBe(422);
  });

  it("rejects a duplicate slug with 409", async () => {
    await call("POST", "/", page());
    expect((await call("POST", "/", page({ title: "Otra" }))).status).toBe(409);
  });

  it("updates and deletes a page; unknown ids are 404", async () => {
    const created = await json(await call("POST", "/", page()));
    expect((await call("PUT", `/${created.id}`, page({ title: "Nuevo" }))).status).toBe(200);
    expect((await call("DELETE", `/${created.id}`)).status).toBe(200);
    expect((await call("PUT", `/${created.id}`, page())).status).toBe(404);
    expect((await call("DELETE", `/${created.id}`)).status).toBe(404);
  });

  it("writes a 301 from the old URL when a published page changes slug", async () => {
    const created = await json(await call("POST", "/", page()));
    await call("PUT", `/${created.id}`, page({ slug: "legal" }));
    expect(await json(await call("GET", "/redirects"))).toEqual([
      expect.objectContaining({ from_path: "/aviso", to_path: "/legal", source: "auto" }),
    ]);
  });

  it("writes no redirect for a draft, or when the slug stays the same", async () => {
    const draft = await json(await call("POST", "/", page({ status: "draft" })));
    await call("PUT", `/${draft.id}`, page({ slug: "legal", status: "draft" }));
    const live = await json(await call("POST", "/", page({ slug: "cookies" })));
    await call("PUT", `/${live.id}`, page({ slug: "cookies", title: "Cookies nuevas" }));
    expect(await json(await call("GET", "/redirects"))).toEqual([]);
  });

  it("refuses a page whose URL is a redirect source", async () => {
    await call("POST", "/redirects", { from: "/viejo", to: "/cart" });
    const res = await call("POST", "/", page({ slug: "viejo" }));
    expect(res.status).toBe(422);
  });
});

describe("redirects", () => {
  it("creates and deletes a manual redirect", async () => {
    const res = await call("POST", "/redirects", { from: "/viejo", to: "/products/tee" });
    expect(res.status).toBe(201);
    expect(await json(res)).toMatchObject({ from_path: "/viejo", to_path: "/products/tee", source: "manual" });
    expect((await call("DELETE", "/redirects?from=%2Fviejo")).status).toBe(200);
    expect((await call("DELETE", "/redirects?from=%2Fviejo")).status).toBe(404);
  });

  it.each([
    ["no leading slash", "viejo", "/x"],
    ["wildcard", "/a*", "/x"],
    ["placeholder", "/a:b", "/x"],
    ["double slash", "//a", "/x"],
    ["reserved path", "/admin/x", "/x"],
    ["javascript target", "/viejo", "javascript:alert(1)"],
    ["protocol-relative target", "/viejo", "//evil.test/x"],
    ["backslash target", "/viejo", "/\\evil.test"],
  ])("rejects a redirect with %s", async (_, from, to) => {
    expect((await call("POST", "/redirects", { from, to })).status).toBe(422);
  });

  it("rejects a duplicate source with 409", async () => {
    await call("POST", "/redirects", { from: "/viejo", to: "/cart" });
    expect((await call("POST", "/redirects", { from: "/viejo", to: "/checkout" })).status).toBe(409);
  });
});

describe("menus", () => {
  const menus = {
    header: [
      { label: "Camisetas", type: "category", value: "camisetas" },
      { label: "Web", type: "url", value: "https://otra.example/x" },
    ],
    footer: [{ label: "Aviso", type: "page", value: "aviso-legal" }],
  };

  it("stores and returns header and footer menus", async () => {
    expect(await json(await call("GET", "/menus"))).toEqual({ menus: {} });
    expect((await call("PUT", "/menus", { menus })).status).toBe(200);
    expect(await json(await call("GET", "/menus"))).toEqual({ menus });
  });

  it.each([
    ["an unknown type", { header: [{ label: "x", type: "email", value: "a" }] }],
    ["a label that is empty", { header: [{ label: "", type: "page", value: "aviso" }] }],
    ["a page value that is not a slug", { header: [{ label: "x", type: "page", value: "Aviso Legal" }] }],
    ["a javascript URL", { header: [{ label: "x", type: "url", value: "javascript:alert(1)" }] }],
    ["a reserved relative URL", { header: [{ label: "x", type: "url", value: "/admin" }] }],
    ["a menu name with capitals", { Header: [] }],
    ["more than 50 items", { header: Array.from({ length: 51 }, () => ({ label: "x", type: "page", value: "a" })) }],
  ])("rejects %s", async (_, input) => {
    expect((await call("PUT", "/menus", { menus: input })).status).toBe(422);
  });
});

describe("store settings", () => {
  const store = {
    name: "Tienda",
    url: "https://shop.example/",
    currency: "EUR",
    legal_name: "Ana Pérez SL",
    tax_id: "B12345678",
    address: "Calle Mayor 1, Madrid",
    email: "info@shop.example",
    phone: "+34 600 000 000",
    age_notice: "Venta de alcohol a mayores de 18 años.",
    age_gate: true,
    min_age: 18,
  };
  const hours = { open: "09:00", close: "18:00", tz: "Europe/Madrid" };

  it("returns empty settings until they are saved", async () => {
    const res = await json(await call("GET", "/store"));
    expect(res).toEqual({ store: {}, routes: expect.objectContaining({ product: "/products/:slug" }), hours: null });
  });

  it("saves the store, routes and hours; the url is stored as its https origin", async () => {
    const res = await call("PUT", "/store", { store, routes: { category: "/c/:slug" }, hours });
    expect(res.status).toBe(200);
    const saved = await json(await call("GET", "/store"));
    expect(saved.store).toMatchObject({ url: "https://shop.example", age_gate: true, min_age: 18 });
    expect(saved.routes).toMatchObject({ category: "/c/:slug", product: "/products/:slug" });
    expect(saved.hours).toEqual(hours);
  });

  it("accepts an unset store url and null hours", async () => {
    expect((await call("PUT", "/store", { store: { ...store, url: "" }, hours: null })).status).toBe(200);
    expect(await json(await call("GET", "/store"))).toMatchObject({ hours: null, store: { url: null } });
  });

  it.each([
    ["an http url", { url: "http://shop.example" }],
    ["a javascript url", { url: "javascript:alert(1)" }],
    ["an unknown currency", { currency: "XXQ" }],
    ["a malformed currency", { currency: "euro" }],
    ["a bad email", { email: "nope" }],
    ["an empty name", { name: "" }],
    ["a min age above 99", { min_age: 150 }],
    ["age_gate that is not a boolean", { age_gate: "yes" }],
  ])("rejects a store with %s", async (_, overrides) => {
    expect((await call("PUT", "/store", { store: { ...store, ...overrides }, hours: null })).status).toBe(422);
  });

  it.each([
    ["a product route without :slug", { product: "/products" }],
    ["a page route without :slug", { page: "/pages" }],
    ["a fixed route with :slug", { cart: "/cart/:slug" }],
    ["two placeholders", { product: "/products/:slug/:slug" }],
    ["a reserved first segment", { products: "/admin/x" }],
    ["an uppercase segment", { products: "/Tienda" }],
    ["two routes that are the same", { cart: "/shop", checkout: "/shop" }],
  ])("rejects routes with %s", async (_, routes) => {
    expect((await call("PUT", "/store", { store, routes, hours: null })).status).toBe(422);
  });

  it.each([
    ["an unpadded time", { open: "9:00", close: "18:00", tz: "Europe/Madrid" }],
    ["an unknown time zone", { open: "09:00", close: "18:00", tz: "Mars/Olympus" }],
    ["a missing close", { open: "09:00", tz: "Europe/Madrid" }],
  ])("rejects hours with %s", async (_, h) => {
    expect((await call("PUT", "/store", { store, routes: {}, hours: h })).status).toBe(422);
  });
});

describe("legal page drafts", () => {
  const store = { name: "Tienda", legal_name: "Ana Pérez SL", tax_id: "B12345678", address: "Calle Mayor 1", email: "info@shop.example" };
  const bodies = async () => (await env.DB.prepare("SELECT slug, title, body_md, template, status FROM pages ORDER BY slug").all()).results as any[];

  it("creates five Spanish drafts, each starting with the review note", async () => {
    await setSetting(env.DB, "store", store);
    const result = await json(await call("POST", "/seed-legal"));
    expect({ ...result, created: result.created.sort() }).toEqual({
      created: ["aviso-legal", "condiciones-de-venta", "envios-y-devoluciones", "politica-de-cookies", "politica-de-privacidad"],
      skipped: [],
    });
    const rows = await bodies();
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row).toMatchObject({ template: "legal", status: "draft" });
      expect(row.body_md.startsWith("**Revisa este texto con un profesional antes de publicarlo.**")).toBe(true);
    }
  });

  it("fills the store placeholders and leaves no Liquid placeholder behind", async () => {
    await setSetting(env.DB, "store", store);
    await call("POST", "/seed-legal");
    const aviso = (await bodies()).find((r) => r.slug === "aviso-legal").body_md;
    expect(aviso).toContain("Ana Pérez SL");
    expect(aviso).toContain("B12345678");
    expect(aviso).toContain("info@shop.example");
    for (const row of await bodies()) expect(row.body_md).not.toContain("{{");
  });

  it("marks an unset store field instead of leaving a placeholder", async () => {
    await call("POST", "/seed-legal");
    const aviso = (await bodies()).find((r) => r.slug === "aviso-legal").body_md;
    expect(aviso).toContain("[completar]");
  });

  it("states the minimum age in the terms only when the age gate is on", async () => {
    await setSetting(env.DB, "store", { ...store, age_gate: true, min_age: 21 });
    await call("POST", "/seed-legal");
    expect((await bodies()).find((r) => r.slug === "condiciones-de-venta").body_md).toContain("21 años");
    await env.DB.prepare("DELETE FROM pages").run();
    await setSetting(env.DB, "store", { ...store, age_gate: false });
    await call("POST", "/seed-legal");
    expect((await bodies()).find((r) => r.slug === "condiciones-de-venta").body_md).not.toContain("años");
  });

  it("skips slugs that exist, so a second run changes nothing", async () => {
    await call("POST", "/", { slug: "aviso-legal", title: "Mi aviso", body_md: "Propio", status: "published" });
    const first = await json(await call("POST", "/seed-legal"));
    expect(first.skipped).toEqual(["aviso-legal"]);
    const second = await json(await call("POST", "/seed-legal"));
    expect(second).toEqual({ created: [], skipped: expect.arrayContaining(["aviso-legal", "politica-de-cookies"]) });
    const rows = await bodies();
    expect(rows).toHaveLength(5);
    expect(rows.find((r) => r.slug === "aviso-legal")).toMatchObject({ title: "Mi aviso", body_md: "Propio", status: "published" });
  });
});

describe("moves never form loops, chains or overwrite manual redirects", () => {
  const redirects = async () => (await env.DB.prepare("SELECT from_path, to_path, source FROM redirects ORDER BY from_path").all()).results;

  it("a page that returns to its old slug drops the redirect that pointed away", async () => {
    const created = await json(await call("POST", "/", page({ slug: "uno" })));
    await call("PUT", `/${created.id}`, page({ slug: "dos" }));
    await call("PUT", `/${created.id}`, page({ slug: "uno" }));
    expect(await redirects()).toEqual([{ from_path: "/dos", to_path: "/uno", source: "auto" }]);
  });

  it("a chain of moves ends at the last URL", async () => {
    const created = await json(await call("POST", "/", page({ slug: "uno" })));
    await call("PUT", `/${created.id}`, page({ slug: "dos" }));
    await call("PUT", `/${created.id}`, page({ slug: "tres" }));
    expect(await redirects()).toEqual([
      { from_path: "/dos", to_path: "/tres", source: "auto" },
      { from_path: "/uno", to_path: "/tres", source: "auto" },
    ]);
  });

  it("a page cannot move onto a URL a manual redirect owns", async () => {
    await call("POST", "/redirects", { from: "/tres", to: "/cart" });
    const created = await json(await call("POST", "/", page({ slug: "uno" })));
    expect((await call("PUT", `/${created.id}`, page({ slug: "tres" }))).status).toBe(422);
  });

  it("the move helper never overwrites a manual redirect", async () => {
    await env.DB.prepare("INSERT INTO redirects (from_path, to_path, source, created_at) VALUES ('/aviso', '/cart', 'manual', 1)").run();
    await env.DB.batch(movedRedirects(env.DB, "/aviso", "/legal"));
    expect(await redirects()).toEqual([{ from_path: "/aviso", to_path: "/cart", source: "manual" }]);
  });
});

describe("manual redirects never shadow a live URL", () => {
  it.each([
    ["a redirect to itself", "/x", "/x"],
    ["a published page", "/aviso", "/cart"],
    ["an active product", "/products/tee", "/cart"],
    ["a category", "/categories/ropa", "/cart"],
    ["a fixed route", "/cart", "/checkout"],
  ])("refuses %s as the source", async (_, from, to) => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO pages (slug, title, body_md, status, updated_at) VALUES ('aviso', 'Aviso', '', 'published', 1)"),
      env.DB.prepare("INSERT INTO products (slug, name, status, kind, vat_rate_bp, custom, created_at, updated_at) VALUES ('tee', 'Tee', 'active', 'simple', 2100, '{}', 1, 1)"),
      env.DB.prepare("INSERT INTO categories (slug, name, position) VALUES ('ropa', 'Ropa', 0)"),
    ]);
    expect((await call("POST", "/redirects", { from, to })).status).toBe(422);
  });

  it("allows a source that only a draft page uses", async () => {
    await call("POST", "/", page({ slug: "borrador", status: "draft" }));
    expect((await call("POST", "/redirects", { from: "/borrador", to: "/cart" })).status).toBe(201);
  });
});

describe("seed-legal skips slugs that are reserved or redirected", () => {
  it("skips a slug that a configured route now uses", async () => {
    await setSetting(env.DB, "routes", { products: "/aviso-legal" });
    const result = await json(await call("POST", "/seed-legal"));
    expect(result.skipped).toContain("aviso-legal");
    expect(result.created).not.toContain("aviso-legal");
  });

  it("skips a slug whose URL already redirects", async () => {
    await call("POST", "/redirects", { from: "/politica-de-cookies", to: "/cart" });
    const result = await json(await call("POST", "/seed-legal"));
    expect(result.skipped).toContain("politica-de-cookies");
    expect(result.created).not.toContain("politica-de-cookies");
  });
});

describe("routes and existing pages", () => {
  const store = { name: "Tienda" };

  it("refuses a route that an existing page already occupies", async () => {
    await call("POST", "/", page({ slug: "aviso" }));
    expect((await call("PUT", "/store", { store, routes: { cart: "/aviso" }, hours: null })).status).toBe(422);
  });

  it("allows a route that no page occupies, and a longer pattern under a page slug", async () => {
    await call("POST", "/", page({ slug: "aviso" }));
    expect((await call("PUT", "/store", { store, routes: { cart: "/carrito" }, hours: null })).status).toBe(200);
    expect((await call("PUT", "/store", { store, routes: { category: "/aviso/:slug" }, hours: null })).status).toBe(200);
  });

  it("does not apply the reserved check to an existing page's unchanged slug", async () => {
    const { results } = await env.DB.prepare("INSERT INTO pages (slug, title, body_md, status, updated_at) VALUES ('cart', 'Carrito', '', 'draft', 1) RETURNING id").all<{ id: number }>();
    expect((await call("PUT", `/${results[0].id}`, page({ slug: "cart", title: "Nuevo", status: "draft" }))).status).toBe(200);
  });

  it("still refuses to move a page onto a reserved slug", async () => {
    const created = await json(await call("POST", "/", page({ slug: "uno", status: "draft" })));
    expect((await call("PUT", `/${created.id}`, page({ slug: "cart", status: "draft" }))).status).toBe(422);
  });
});

describe("legal text details", () => {
  const body = async (slug: string) => (await env.DB.prepare("SELECT body_md FROM pages WHERE slug = ?").bind(slug).first<{ body_md: string }>())!.body_md;

  it("fills the commercial registry entry, or marks it when empty", async () => {
    await setSetting(env.DB, "store", { name: "Tienda", registry: "Registro Mercantil de Madrid, tomo 1, folio 2" });
    await call("POST", "/seed-legal");
    expect(await body("aviso-legal")).toContain("Registro Mercantil de Madrid, tomo 1, folio 2");
    await env.DB.prepare("DELETE FROM pages").run();
    await setSetting(env.DB, "store", { name: "Tienda" });
    await call("POST", "/seed-legal");
    expect(await body("aviso-legal")).toContain("Registro Mercantil:** [completar]");
  });

  it("states prices in the store currency", async () => {
    await setSetting(env.DB, "store", { name: "Tienda", currency: "USD" });
    await call("POST", "/seed-legal");
    expect(await body("condiciones-de-venta")).toContain("en USD");
  });

  it("names Cloudflare and Turnstile in the cookies policy and the privacy processors", async () => {
    await setSetting(env.DB, "store", { name: "Tienda" });
    await call("POST", "/seed-legal");
    expect(await body("politica-de-cookies")).toMatch(/Cloudflare[\s\S]*Turnstile/);
    const privacy = await body("politica-de-privacidad");
    expect(privacy).toContain("Cloudflare");
    expect(privacy).toContain("Turnstile");
    expect(privacy).toContain("Stripe");
  });
});

describe("store registry", () => {
  it("stores the commercial registry entry", async () => {
    await call("PUT", "/store", { store: { name: "Tienda", registry: "Registro Mercantil de Madrid" }, hours: null });
    expect(await json(await call("GET", "/store"))).toMatchObject({ store: { registry: "Registro Mercantil de Madrid" } });
  });
});

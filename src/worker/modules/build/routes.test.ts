import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../../env";
import { createSession, SESSION_COOKIE } from "../../lib/session";
import { getSetting } from "../../lib/settings";
import build from "./routes";

const TOKEN = "build-token";
const admin = "owner@example.com";
const bytes = new Uint8Array([82, 73, 70, 70]);
const bearer = { authorization: `Bearer ${TOKEN}` };
// Non-GET admin requests send the Origin of the request URL (app.request uses http://localhost).
const origin = { origin: "http://localhost" };
const withEnv = (extra: Partial<Env> = {}) => ({ ...env, BUILD_TOKEN: TOKEN, ...extra }) as Env;

async function sessionHeaders(): Promise<Record<string, string>> {
  await env.DB.prepare("INSERT INTO admins (email, created_at) VALUES (?, 1)").bind(admin).run();
  return { ...origin, cookie: `${SESSION_COOKIE}=${await createSession(env.DB, admin)}` };
}

async function seedCatalog(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO categories (id, slug, name, position) VALUES (1, 'camisetas', 'Camisetas', 0)"),
    env.DB.prepare(
      "INSERT INTO products (id, slug, name, status, vat_rate_bp, custom, created_at, updated_at) VALUES (1, 'camiseta', 'Camiseta', 'active', 2100, '{\"material\":\"Algodón\"}', 1, 1)",
    ),
    env.DB.prepare(
      "INSERT INTO products (id, slug, name, status, vat_rate_bp, created_at, updated_at) VALUES (2, 'borrador', 'Borrador', 'draft', 2100, 1, 1)",
    ),
    env.DB.prepare("INSERT INTO product_categories (product_id, category_id) VALUES (1, 1)"),
    env.DB.prepare("INSERT INTO variants (id, product_id, options, price_cents, stock) VALUES (1, 1, '{\"size\":\"M\"}', 1250, 4)"),
    env.DB.prepare("INSERT INTO variants (id, product_id, options, price_cents) VALUES (2, 2, '{}', 999)"),
    env.DB.prepare("INSERT INTO images (id, product_id, alt, position) VALUES (1, 1, 'Frontal', 0)"),
    env.DB.prepare(
      "INSERT INTO image_files (image_id, kind, mime, width, height, sha256, bytes) VALUES (1, 'w480', 'image/webp', 480, 480, ?, ?)",
    ).bind("a".repeat(64), bytes),
    env.DB.prepare("INSERT INTO settings (key, value) VALUES ('store', '{\"name\":\"Tienda\"}')"),
    env.DB.prepare("INSERT INTO settings (key, value) VALUES ('payments.stripe_secret', '\"sk_live_x\"')"),
    env.DB.prepare("INSERT INTO settings (key, value) VALUES ('payments.webhook', '\"whsec_x\"')"),
    env.DB.prepare("INSERT INTO settings (key, value) VALUES ('payments.manual', '{\"bank\":\"ES00\"}')"),
    env.DB.prepare("INSERT INTO settings (key, value) VALUES ('shipping.rates', '[{\"price\":500}]')"),
    env.DB.prepare("INSERT INTO settings (key, value) VALUES ('email', '\"ops@example.com\"')"),
    env.DB.prepare("INSERT INTO settings (key, value) VALUES ('brand.new_key', '\"surprise\"')"),
    env.DB.prepare("INSERT INTO settings (key, value) VALUES ('hours', '{\"open\":\"08:00\"}')"),
  ]);
}

const schema = {
  settings: [{ key: "accent", type: "color", label: "Accent", default: "#c9a227" }],
  sections: [{ type: "hero", label: "Hero", settings: [{ key: "title", type: "text", label: "Title" }] }],
  product_fields: [{ key: "material", type: "text", label: "Material" }],
};

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /export", () => {
  it("answers 503 build_token_missing when BUILD_TOKEN is unset, so a forgotten secret fails the build", async () => {
    const res = await build.request("/export", { headers: bearer }, withEnv({ BUILD_TOKEN: undefined }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "build_token_missing" });
  });

  it("rejects a wrong token", async () => {
    const res = await build.request("/export", { headers: { authorization: "Bearer nope" } }, withEnv());
    expect(res.status).toBe(401);
  });

  it("returns active products with variants, categories and image metadata, never image bytes or secret settings", async () => {
    await seedCatalog();
    const res = await build.request("/export", { headers: bearer }, withEnv());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.products.map((p: { slug: string }) => p.slug)).toEqual(["camiseta"]);
    expect(body.products[0].custom).toEqual({ material: "Algodón" });
    expect(body.variants.map((v: { id: number }) => v.id)).toEqual([1]);
    expect(body.variants[0].options).toEqual({ size: "M" });
    expect(body.product_categories).toEqual([{ product_id: 1, category_id: 1 }]);
    expect(body.categories.map((c: { slug: string }) => c.slug)).toEqual(["camisetas"]);
    expect(body.image_files).toEqual([{ image_id: 1, kind: "w480", mime: "image/webp", width: 480, height: 480, sha256: "a".repeat(64) }]);
    expect(body.settings).toEqual({ store: { name: "Tienda" }, hours: { open: "08:00" } });
    expect(JSON.stringify(body)).not.toContain("sk_live_x");
    expect(JSON.stringify(body)).not.toContain("whsec_x");
    for (const leaked of ["ES00", "ops@example.com", "surprise", "500"]) expect(JSON.stringify(body)).not.toContain(leaked);
  });
});

describe("GET /export/images/:id/:kind", () => {
  it("streams the stored bytes with their mime type", async () => {
    await seedCatalog();
    const res = await build.request("/export/images/1/w480", { headers: bearer }, withEnv({ IMAGES: undefined }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  it("streams from R2 when the IMAGES bucket is bound", async () => {
    await seedCatalog();
    await env.IMAGES!.put("images/1/w480", bytes);
    const res = await build.request("/export/images/1/w480", { headers: bearer }, withEnv());
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  it("is not found for an unknown file and rejects a malformed id", async () => {
    await seedCatalog();
    expect((await build.request("/export/images/1/w960", { headers: bearer }, withEnv())).status).toBe(404);
    expect((await build.request("/export/images/x/w480", { headers: bearer }, withEnv())).status).toBe(400);
  });
});

describe("POST /theme-schema", () => {
  it("stores the schema the build sends", async () => {
    const res = await build.request(
      "/theme-schema",
      { method: "POST", headers: { ...bearer, "content-type": "application/json" }, body: JSON.stringify(schema) },
      withEnv(),
    );
    expect(res.status).toBe(200);
    expect(await getSetting(env.DB, "theme.schema", null)).toEqual({ settings: schema.settings, sections: schema.sections });
    expect(await getSetting(env.DB, "theme.product_fields", null)).toEqual(schema.product_fields);
  });

  it("rejects an unknown field type with 400 and stores nothing", async () => {
    const bad = { settings: [{ key: "x", type: "script", label: "X" }] };
    const res = await build.request(
      "/theme-schema",
      { method: "POST", headers: { ...bearer, "content-type": "application/json" }, body: JSON.stringify(bad) },
      withEnv(),
    );
    expect(res.status).toBe(400);
    expect(await getSetting(env.DB, "theme.schema", null)).toBeNull();
  });
});

describe("theme settings", () => {
  it("PUT validates values against the schema and stores them", async () => {
    await build.request(
      "/theme-schema",
      { method: "POST", headers: { ...bearer, "content-type": "application/json" }, body: JSON.stringify(schema) },
      withEnv(),
    );
    const headers = { ...(await sessionHeaders()), "content-type": "application/json" };
    const put = (body: unknown) =>
      build.request("/theme-settings", { method: "PUT", headers, body: JSON.stringify(body) }, withEnv());

    const ok = { settings: { accent: "#112233" }, home_sections: [{ type: "hero", settings: { title: "Hola" } }] };
    expect((await put(ok)).status).toBe(200);
    expect(await getSetting(env.DB, "theme.settings", null)).toEqual({ accent: "#112233" });
    expect(await getSetting(env.DB, "theme.home_sections", null)).toEqual(ok.home_sections);

    expect((await put({ ...ok, settings: { accent: "red; background:url(x)" } })).status).toBe(400);
    expect((await put({ ...ok, settings: { unknown: "x" } })).status).toBe(400);
    expect((await put({ ...ok, home_sections: [{ type: "nope", settings: {} }] })).status).toBe(400);
  });

  it("PUT needs an admin session", async () => {
    const res = await build.request(
      "/theme-settings",
      { method: "PUT", headers: { ...origin, "content-type": "application/json" }, body: "{}" },
      withEnv(),
    );
    expect(res.status).toBe(401);
  });
});

describe("publish", () => {
  it("calls the deploy hook and records who published", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
    const headers = await sessionHeaders();
    const hook = withEnv({ DEPLOY_HOOK_URL: "https://api.example.com/hook" });
    const res = await build.request("/publish", { method: "POST", headers }, hook);
    expect(res.status).toBe(202);
    expect(fetchSpy).toHaveBeenCalledWith("https://api.example.com/hook", expect.objectContaining({ method: "POST", signal: expect.any(AbortSignal) }));

    const status = await build.request("/status", { headers }, hook);
    expect(await status.json()).toMatchObject({ configured: true, last_publish: { by: admin } });
  });

  it("needs an admin session", async () => {
    const res = await build.request("/publish", { method: "POST", headers: origin }, withEnv({ DEPLOY_HOOK_URL: "https://x.test" }));
    expect(res.status).toBe(401);
  });

  it("is a conflict when no deploy hook is configured", async () => {
    const res = await build.request("/publish", { method: "POST", headers: await sessionHeaders() }, withEnv());
    expect(res.status).toBe(409);
  });

  it("is a bad gateway when the hook does not answer in time", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    const headers = await sessionHeaders();
    const hook = withEnv({ DEPLOY_HOOK_URL: "https://api.example.com/hook" });
    expect((await build.request("/publish", { method: "POST", headers }, hook)).status).toBe(502);
  });

  it("does not record a publish when the hook fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 500 }));
    const headers = await sessionHeaders();
    const hook = withEnv({ DEPLOY_HOOK_URL: "https://api.example.com/hook" });
    expect((await build.request("/publish", { method: "POST", headers }, hook)).status).toBe(502);
    expect(await getSetting(env.DB, "build.last_publish", null)).toBeNull();
  });
});

describe("GET /export stock of bundles", () => {
  it("exports what a bundle can actually sell instead of its own untracked stock", async () => {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO products (id, slug, name, status, kind, vat_rate_bp, created_at, updated_at) VALUES (50, 'pack', 'Pack', 'active', 'bundle', 2100, ?, ?)").bind(now, now),
      env.DB.prepare("INSERT INTO products (id, slug, name, status, kind, vat_rate_bp, created_at, updated_at) VALUES (51, 'tee', 'Tee', 'active', 'simple', 2100, ?, ?)").bind(now, now),
      env.DB.prepare("INSERT INTO variants (id, product_id, sku, options, price_cents, stock, position) VALUES (50, 50, 'PACK', '{}', 900, NULL, 0)"),
      env.DB.prepare("INSERT INTO variants (id, product_id, sku, options, price_cents, stock, position) VALUES (51, 51, 'TEE', '{}', 500, 3, 0)"),
      env.DB.prepare("INSERT INTO bundle_items (bundle_variant_id, component_variant_id, quantity) VALUES (50, 51, 2)"),
    ]);
    const body = (await (await build.request("/export", { headers: bearer }, withEnv())).json()) as { variants: { id: number; stock: number | null }[] };
    expect(Object.fromEntries(body.variants.map((v) => [v.id, v.stock]))).toEqual({ 50: 1, 51: 3 });
  });
});

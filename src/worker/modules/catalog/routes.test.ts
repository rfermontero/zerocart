import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../../env";
import { createSession, SESSION_COOKIE } from "../../lib/session";
import { setSetting } from "../../lib/settings";
import catalog from "./routes";

let cookie: string;

beforeEach(async () => {
  await env.DB.prepare("INSERT INTO admins (email, created_at) VALUES (?, ?)").bind("owner@example.com", Date.now()).run();
  cookie = `${SESSION_COOKIE}=${await createSession(env.DB, "owner@example.com")}`;
});

const ORIGIN = "http://localhost";

const call = (method: string, path: string, body?: unknown, e: Env = env) =>
  catalog.request(
    path,
    {
      method,
      headers: { cookie, "content-type": "application/json", ...(method === "GET" ? {} : { origin: ORIGIN }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    e,
  );

const json = async <T = any>(res: Response): Promise<T> => (await res.json()) as T;

const category = (overrides: Record<string, unknown> = {}) => ({ slug: "shirts", name: "Shirts", ...overrides });

const product = (overrides: Record<string, unknown> = {}) => ({
  slug: "tee",
  name: "Tee",
  status: "active",
  vat_rate_bp: 2100,
  category_ids: [],
  variants: [{ sku: "TEE-M", options: { size: "M" }, price_cents: 1500, stock: 3 }],
  ...overrides,
});

describe("auth", () => {
  it("rejects requests without an admin session with 401", async () => {
    const res = await SELF.fetch("https://example.com/api/catalog/categories");
    expect(res.status).toBe(401);
  });
});

describe("categories", () => {
  it("creates a category and lists it", async () => {
    const res = await call("POST", "/categories", category({ position: 2, seo_title: "Shirts SEO" }));
    expect(res.status).toBe(201);
    expect(await json(res)).toMatchObject({ slug: "shirts", name: "Shirts", position: 2, parent_id: null, seo_title: "Shirts SEO" });
    expect(await json(await call("GET", "/categories"))).toEqual([expect.objectContaining({ slug: "shirts" })]);
  });

  it.each([
    ["uppercase", "Shirts"],
    ["spaces", "t shirts"],
    ["leading dash", "-shirts"],
    ["double dash", "t--shirts"],
  ])("rejects a slug with %s", async (_, slug) => {
    expect((await call("POST", "/categories", category({ slug }))).status).toBe(422);
  });

  it("rejects a duplicate slug with 409", async () => {
    await call("POST", "/categories", category());
    const res = await call("POST", "/categories", category({ name: "Other" }));
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: "conflict", field: "slug" });
  });

  it("rejects a missing name and an unknown parent", async () => {
    expect((await call("POST", "/categories", { slug: "a" })).status).toBe(422);
    expect((await call("POST", "/categories", category({ parent_id: 999 }))).status).toBe(422);
  });

  it("updates a category and refuses a parent cycle", async () => {
    const parent = await json(await call("POST", "/categories", category({ slug: "clothes", name: "Clothes" })));
    const child = await json(await call("POST", "/categories", category({ parent_id: parent.id })));
    expect((await call("PUT", `/categories/${child.id}`, category({ parent_id: child.id }))).status).toBe(422);
    expect((await call("PUT", `/categories/${parent.id}`, category({ slug: "clothing", name: "Clothing", parent_id: child.id }))).status).toBe(422);
    const res = await call("PUT", `/categories/${child.id}`, category({ slug: "tees", name: "Tees", parent_id: parent.id }));
    expect(await json(res)).toMatchObject({ slug: "tees", parent_id: parent.id });
  });

  it("deleting a parent detaches its children and unknown ids are 404", async () => {
    const parent = await json(await call("POST", "/categories", category({ slug: "clothes", name: "Clothes" })));
    const child = await json(await call("POST", "/categories", category({ parent_id: parent.id })));
    expect((await call("DELETE", `/categories/${parent.id}`)).status).toBe(200);
    expect(await json(await call("GET", "/categories"))).toEqual([expect.objectContaining({ id: child.id, parent_id: null })]);
    expect((await call("DELETE", `/categories/${parent.id}`)).status).toBe(404);
  });
});

describe("products", () => {
  it("creates a product with variants and categories and returns the same shape on GET", async () => {
    const cat = await json(await call("POST", "/categories", category()));
    const res = await call(
      "POST",
      "/products",
      product({
        description: "Soft",
        min_age: 16,
        seo_description: "A tee",
        category_ids: [cat.id],
        variants: [
          { sku: "TEE-M", options: { size: "M", colour: "red" }, price_cents: 1500, stock: 3 },
          { sku: null, options: {}, price_cents: 1600, stock: null },
        ],
      }),
    );
    expect(res.status).toBe(201);
    const created = await json(res);
    const read = await json(await call("GET", `/products/${created.id}`));
    expect(read).toEqual(created);
    expect(read).toMatchObject({
      slug: "tee",
      status: "active",
      kind: "simple",
      vat_rate_bp: 2100,
      min_age: 16,
      custom: {},
      category_ids: [cat.id],
      images: [],
      variants: [
        { sku: "TEE-M", options: { size: "M", colour: "red" }, price_cents: 1500, stock: 3 },
        { sku: null, options: {}, price_cents: 1600, stock: null },
      ],
    });
  });

  it("links variants and categories to the product they were created with", async () => {
    const a = await json(await call("POST", "/categories", category({ slug: "a", name: "A" })));
    const b = await json(await call("POST", "/categories", category({ slug: "b", name: "B" })));
    const first = await json(await call("POST", "/products", product({ slug: "first", category_ids: [a.id] })));
    const second = await json(
      await call("POST", "/products", product({
        slug: "second",
        category_ids: [a.id, b.id],
        variants: [
          { sku: "X1", options: {}, price_cents: 1, stock: null },
          { sku: "X2", options: {}, price_cents: 2, stock: null },
        ],
      })),
    );
    expect(await json(await call("GET", `/products/${second.id}`))).toMatchObject({
      category_ids: [a.id, b.id],
      variants: [expect.objectContaining({ sku: "X1" }), expect.objectContaining({ sku: "X2" })],
    });
    expect(await json(await call("GET", `/products/${first.id}`))).toMatchObject({
      category_ids: [a.id],
      variants: [expect.objectContaining({ sku: "TEE-M" })],
    });
  });

  it("lists products with their lowest price", async () => {
    await call("POST", "/products", product());
    expect(await json(await call("GET", "/products"))).toEqual([
      expect.objectContaining({ slug: "tee", status: "active", price_cents: 1500 }),
    ]);
  });

  it.each([
    ["an unknown status", { status: "published" }],
    ["a bad slug", { slug: "Tee Shirt" }],
    ["a VAT rate above 10000", { vat_rate_bp: 10001 }],
    ["a negative VAT rate", { vat_rate_bp: -1 }],
    ["a non-integer VAT rate", { vat_rate_bp: 21.5 }],
    ["min_age 100", { min_age: 100 }],
    ["min_age -1", { min_age: -1 }],
    ["a negative price", { variants: [{ sku: null, options: {}, price_cents: -1, stock: null }] }],
    ["a fractional price", { variants: [{ sku: null, options: {}, price_cents: 1.5, stock: null }] }],
    ["a negative stock", { variants: [{ sku: null, options: {}, price_cents: 1, stock: -1 }] }],
    ["non-string option values", { variants: [{ sku: null, options: { size: 3 }, price_cents: 1, stock: null }] }],
    ["an unknown category", { category_ids: [999] }],
    ["no variants", { variants: [] }],
  ])("rejects %s with 422", async (_, overrides) => {
    expect((await call("POST", "/products", product(overrides))).status).toBe(422);
  });

  it("rejects a duplicate product slug with 409", async () => {
    await call("POST", "/products", product());
    const res = await call("POST", "/products", product());
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: "conflict", field: "slug" });
  });

  it("rolls back the whole product when one variant SKU is duplicated", async () => {
    const res = await call(
      "POST",
      "/products",
      product({
        variants: [
          { sku: "SAME", options: {}, price_cents: 1, stock: null },
          { sku: "SAME", options: {}, price_cents: 2, stock: null },
        ],
      }),
    );
    expect(res.status).toBe(409);
    const counts = await env.DB.batch([
      env.DB.prepare("SELECT COUNT(*) AS n FROM products"),
      env.DB.prepare("SELECT COUNT(*) AS n FROM variants"),
    ]);
    expect(counts.map((r) => (r.results[0] as { n: number }).n)).toEqual([0, 0]);
  });

  it("malformed JSON is 400", async () => {
    const res = await catalog.request("/products", { method: "POST", headers: { cookie, origin: ORIGIN, "content-type": "application/json" }, body: "{" }, env);
    expect(res.status).toBe(400);
  });

  it("PUT replaces the category links, keeps kept variant ids, drops and adds variants", async () => {
    const a = await json(await call("POST", "/categories", category({ slug: "a", name: "A" })));
    const b = await json(await call("POST", "/categories", category({ slug: "b", name: "B" })));
    const created = await json(
      await call("POST", "/products", product({ category_ids: [a.id], variants: [
        { sku: "S", options: { size: "S" }, price_cents: 100, stock: 1 },
        { sku: "M", options: { size: "M" }, price_cents: 200, stock: 1 },
      ] })),
    );
    const keptId = created.variants[0].id;
    const res = await call("PUT", `/products/${created.id}`, product({
      name: "Tee v2",
      category_ids: [b.id],
      variants: [
        { id: keptId, sku: "S", options: { size: "S" }, price_cents: 150, stock: 4 },
        { sku: "L", options: { size: "L" }, price_cents: 250, stock: null },
      ],
    }));
    expect(res.status).toBe(200);
    const updated = await json(res);
    expect(updated).toMatchObject({ name: "Tee v2", category_ids: [b.id] });
    expect(updated.variants).toEqual([
      expect.objectContaining({ id: keptId, sku: "S", price_cents: 150, stock: 4 }),
      expect.objectContaining({ sku: "L", price_cents: 250, stock: null }),
    ]);
  });

  it("PUT refuses variant ids that belong to another product", async () => {
    const other = await json(await call("POST", "/products", product({ slug: "other", variants: [{ sku: "O", options: {}, price_cents: 1, stock: null }] })));
    const mine = await json(await call("POST", "/products", product()));
    const res = await call("PUT", `/products/${mine.id}`, product({ variants: [{ id: other.variants[0].id, sku: "O", options: {}, price_cents: 1, stock: null }] }));
    expect(res.status).toBe(422);
  });

  it("unknown product ids are 404 on GET and PUT", async () => {
    expect((await call("GET", "/products/999")).status).toBe(404);
    expect((await call("PUT", "/products/999", product())).status).toBe(404);
  });

  it("DELETE archives the product and keeps the row", async () => {
    const created = await json(await call("POST", "/products", product()));
    const res = await call("DELETE", `/products/${created.id}`);
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ id: created.id, status: "archived" });
    const row = await env.DB.prepare("SELECT status FROM products WHERE id = ?").bind(created.id).first<{ status: string }>();
    expect(row?.status).toBe("archived");
    expect((await call("DELETE", "/products/999")).status).toBe(404);
  });
});

describe("custom product fields", () => {
  it("without a theme schema accepts a flat object of strings, numbers and booleans", async () => {
    const res = await call("POST", "/products", product({ custom: { material: "wool", pieces: 2, organic: true } }));
    expect(res.status).toBe(201);
    expect(await json(res)).toMatchObject({ custom: { material: "wool", pieces: 2, organic: true } });
  });

  it("without a theme schema rejects nested values and objects over 16 KB", async () => {
    expect((await call("POST", "/products", product({ custom: { nested: { a: 1 } } }))).status).toBe(422);
    expect((await call("POST", "/products", product({ custom: ["a"] }))).status).toBe(422);
    expect((await call("POST", "/products", product({ custom: { big: "x".repeat(16 * 1024) } }))).status).toBe(422);
  });

  describe("with theme.product_fields", () => {
    beforeEach(async () => {
      await setSetting(env.DB, "theme.product_fields", [
        { key: "colour", type: "color", required: true },
        { key: "material", type: "select", options: ["wool", "cotton"] },
        { key: "story", type: "textarea" },
        { key: "tagline", type: "text" },
        { key: "photo", type: "image" },
      ]);
    });

    it("stores an image field as the id of an existing image", async () => {
      await env.DB.prepare("INSERT INTO images (id, alt, position) VALUES (7, NULL, 0)").run();
      const res = await call("POST", "/products", product({ custom: { colour: "#000000", photo: 7 } }));
      expect(res.status).toBe(201);
      expect(await json(res)).toMatchObject({ custom: { photo: 7 } });
    });

    it("accepts values that match the schema and skips empty ones", async () => {
      const res = await call("POST", "/products", product({ custom: { colour: "#A0B1C2", material: "wool", story: "Long", tagline: "" } }));
      expect(res.status).toBe(201);
      expect(await json(res)).toMatchObject({ custom: { colour: "#A0B1C2", material: "wool", story: "Long" } });
    });

    it.each([
      ["a missing required field", { material: "wool" }],
      ["a colour that is not #rrggbb", { colour: "red" }],
      ["a select value outside its options", { colour: "#000000", material: "silk" }],
      ["a key that is not in the schema", { colour: "#000000", extra: "x" }],
      ["a text value that is not a string", { colour: "#000000", tagline: 5 }],
      ["a text longer than 500 characters", { colour: "#000000", tagline: "x".repeat(501) }],
      ["an image given as a URL", { colour: "#000000", photo: "https://example.com/x.png" }],
      ["an image given as a javascript: URL", { colour: "#000000", photo: "javascript:alert(1)" }],
      ["an image id given as a string", { colour: "#000000", photo: "7" }],
      ["an image id of zero", { colour: "#000000", photo: 0 }],
      ["a fractional image id", { colour: "#000000", photo: 1.5 }],
      ["an image id that does not exist", { colour: "#000000", photo: 999 }],
    ])("rejects %s with 422", async (_, custom) => {
      expect((await call("POST", "/products", product({ custom }))).status).toBe(422);
    });

    it("GET /product-fields returns the schema", async () => {
      const res = await call("GET", "/product-fields");
      expect(await json(res)).toEqual(expect.arrayContaining([expect.objectContaining({ key: "colour", type: "color" })]));
    });
  });

  it("GET /product-fields is an empty list without a schema", async () => {
    expect(await json(await call("GET", "/product-fields"))).toEqual([]);
  });
});

describe("slug changes leave a 301 behind", () => {
  const redirects = async () => (await env.DB.prepare("SELECT from_path, to_path, source FROM redirects ORDER BY from_path").all()).results;

  it("moves an active product's URL", async () => {
    const created = await json(await call("POST", "/products", product()));
    await call("PUT", `/products/${created.id}`, product({ slug: "camiseta" }));
    expect(await redirects()).toEqual([{ from_path: "/products/tee", to_path: "/products/camiseta", source: "auto" }]);
  });

  it("moves a category's URL", async () => {
    const created = await json(await call("POST", "/categories", category()));
    await call("PUT", `/categories/${created.id}`, category({ slug: "ropa" }));
    expect(await redirects()).toEqual([{ from_path: "/categories/shirts", to_path: "/categories/ropa", source: "auto" }]);
  });

  it("writes nothing for an archived product, or when the slug stays", async () => {
    const created = await json(await call("POST", "/products", product({ status: "archived" })));
    await call("PUT", `/products/${created.id}`, product({ slug: "camiseta", status: "archived" }));
    await call("PUT", `/products/${created.id}`, product({ slug: "camiseta", status: "archived", name: "Nueva" }));
    expect(await redirects()).toEqual([]);
  });
});

describe("product and category moves never form loops or chains", () => {
  const redirects = async () => (await env.DB.prepare("SELECT from_path, to_path, source FROM redirects ORDER BY from_path").all()).results;

  it("a product that returns to its old slug drops the redirect that pointed away", async () => {
    const created = await json(await call("POST", "/products", product()));
    await call("PUT", `/products/${created.id}`, product({ slug: "camiseta" }));
    await call("PUT", `/products/${created.id}`, product({ slug: "tee" }));
    expect(await redirects()).toEqual([{ from_path: "/products/camiseta", to_path: "/products/tee", source: "auto" }]);
  });

  it("a product chain ends at the last URL", async () => {
    const created = await json(await call("POST", "/products", product()));
    await call("PUT", `/products/${created.id}`, product({ slug: "camiseta" }));
    await call("PUT", `/products/${created.id}`, product({ slug: "otra" }));
    expect(await redirects()).toEqual([
      { from_path: "/products/camiseta", to_path: "/products/otra", source: "auto" },
      { from_path: "/products/tee", to_path: "/products/otra", source: "auto" },
    ]);
  });

  it("a category that returns to its old slug drops the redirect that pointed away", async () => {
    const created = await json(await call("POST", "/categories", category()));
    await call("PUT", `/categories/${created.id}`, category({ slug: "ropa" }));
    await call("PUT", `/categories/${created.id}`, category({ slug: "shirts" }));
    expect(await redirects()).toEqual([{ from_path: "/categories/ropa", to_path: "/categories/shirts", source: "auto" }]);
  });

  it("a category chain ends at the last URL", async () => {
    const created = await json(await call("POST", "/categories", category()));
    await call("PUT", `/categories/${created.id}`, category({ slug: "ropa" }));
    await call("PUT", `/categories/${created.id}`, category({ slug: "moda" }));
    expect(await redirects()).toEqual([
      { from_path: "/categories/ropa", to_path: "/categories/moda", source: "auto" },
      { from_path: "/categories/shirts", to_path: "/categories/moda", source: "auto" },
    ]);
  });

  it("a product cannot move onto a URL a manual redirect owns", async () => {
    await env.DB.prepare("INSERT INTO redirects (from_path, to_path, source, created_at) VALUES ('/products/camiseta', '/cart', 'manual', 1)").run();
    const created = await json(await call("POST", "/products", product()));
    expect((await call("PUT", `/products/${created.id}`, product({ slug: "camiseta" }))).status).toBe(422);
  });

  it("a category cannot move onto a URL a manual redirect owns", async () => {
    await env.DB.prepare("INSERT INTO redirects (from_path, to_path, source, created_at) VALUES ('/categories/ropa', '/cart', 'manual', 1)").run();
    const created = await json(await call("POST", "/categories", category()));
    expect((await call("PUT", `/categories/${created.id}`, category({ slug: "ropa" }))).status).toBe(422);
  });
});

describe("creating an item on a freed URL", () => {
  const redirects = async () => (await env.DB.prepare("SELECT from_path, to_path, source FROM redirects ORDER BY from_path").all()).results;
  const activeSlugs = async () => (await env.DB.prepare("SELECT slug FROM products WHERE status = 'active' ORDER BY slug").all<{ slug: string }>()).results.map((r) => r.slug);

  it("a new active product takes the URL, drops the redirect, and is listed for the export", async () => {
    const created = await json(await call("POST", "/products", product()));
    await call("PUT", `/products/${created.id}`, product({ slug: "camiseta" }));
    expect(await redirects()).toEqual([{ from_path: "/products/tee", to_path: "/products/camiseta", source: "auto" }]);
    const fresh = product({ variants: [{ sku: "TEE-NEW", options: { size: "M" }, price_cents: 1500, stock: 3 }] });
    expect((await call("POST", "/products", fresh)).status).toBe(201);
    expect(await redirects()).toEqual([]);
    expect(await activeSlugs()).toEqual(["camiseta", "tee"]);
  });

  it("a new category takes the URL and drops the redirect", async () => {
    const created = await json(await call("POST", "/categories", category()));
    await call("PUT", `/categories/${created.id}`, category({ slug: "ropa" }));
    expect((await call("POST", "/categories", category())).status).toBe(201);
    expect(await redirects()).toEqual([]);
  });

  it("a new category cannot take a URL a manual redirect owns", async () => {
    await env.DB.prepare("INSERT INTO redirects (from_path, to_path, source, created_at) VALUES ('/categories/shirts', '/cart', 'manual', 1)").run();
    expect((await call("POST", "/categories", category())).status).toBe(422);
  });
});

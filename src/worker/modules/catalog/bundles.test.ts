import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { createSession, SESSION_COOKIE } from "../../lib/session";
import catalog from "./routes";

let cookie: string;

beforeEach(async () => {
  await env.DB.prepare("INSERT INTO admins (email, created_at) VALUES (?, ?)").bind("owner@example.com", Date.now()).run();
  cookie = `${SESSION_COOKIE}=${await createSession(env.DB, "owner@example.com")}`;
});

const ORIGIN = "http://localhost";
const call = (method: string, path: string, body?: unknown) =>
  catalog.request(
    path,
    {
      method,
      headers: { cookie, "content-type": "application/json", ...(method === "GET" ? {} : { origin: ORIGIN }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );
const json = async <T = any>(res: Response): Promise<T> => (await res.json()) as T;

const simple = (slug: string, overrides: Record<string, unknown> = {}) => ({
  slug,
  name: slug,
  status: "active",
  vat_rate_bp: 2100,
  category_ids: [],
  variants: [{ sku: null, options: {}, price_cents: 1000, stock: 5 }],
  ...overrides,
});

const bundle = (variantId: number, overrides: Record<string, unknown> = {}) => {
  const slug = (overrides.slug as string | undefined) ?? "gift";
  return {
    slug,
    name: "Gift box",
    status: "active",
    kind: "bundle",
    vat_rate_bp: 2100,
    category_ids: [],
    variants: [{ sku: `${slug}-sku`, options: {}, price_cents: 4500, stock: null }],
    components: [{ variant_id: variantId, quantity: 2 }],
    ...overrides,
  };
};

// Creates a simple product and returns its id and the id of its only variant.
async function component(slug: string, overrides: Record<string, unknown> = {}): Promise<{ id: number; variantId: number }> {
  const p = await json(await call("POST", "/products", simple(slug, overrides)));
  return { id: p.id, variantId: p.variants[0].id };
}

describe("bundle products", () => {
  it("stores the bundle variant and its components and returns them", async () => {
    const tee = await component("tee");
    const res = await call("POST", "/products", bundle(tee.variantId));
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body).toMatchObject({ kind: "bundle", components: [{ variant_id: tee.variantId, quantity: 2 }] });
    expect(body.variants).toHaveLength(1);
    expect(await json(await call("GET", `/products/${body.id}`))).toMatchObject({
      components: [{ variant_id: tee.variantId, quantity: 2 }],
    });
  });

  it("replaces the components when the bundle is saved again", async () => {
    const tee = await component("tee");
    const mug = await component("mug");
    const id = (await json(await call("POST", "/products", bundle(tee.variantId)))).id;
    const res = await call("PUT", `/products/${id}`, bundle(mug.variantId, { components: [{ variant_id: mug.variantId, quantity: 1 }] }));
    expect(await json(res)).toMatchObject({ components: [{ variant_id: mug.variantId, quantity: 1 }] });
  });

  it("refuses to delete a component variant while a bundle uses it", async () => {
    const tee = await component("tee");
    await call("POST", "/products", bundle(tee.variantId));
    const res = await call("PUT", `/products/${tee.id}`, simple("tee", { variants: [{ sku: "NEW", options: {}, price_cents: 1000, stock: 1 }] }));
    expect(res.status).toBe(409);
    expect(await json(await call("GET", `/products/${tee.id}`))).toMatchObject({ variants: [expect.objectContaining({ id: tee.variantId })] });
  });

  it("rejects components on a simple product with 422", async () => {
    const tee = await component("tee");
    const res = await call("POST", "/products", simple("set", { components: [{ variant_id: tee.variantId, quantity: 1 }] }));
    expect(res.status).toBe(422);
  });
});

describe("bundle validation", () => {
  type Ids = { tee: number; bundleVariant: number };
  const cases: [string, (ids: Ids) => Record<string, unknown>][] = [
    ["no components", () => ({ components: [] })],
    ["two variants", () => ({ variants: [{ sku: "A", options: {}, price_cents: 1, stock: null }, { sku: "B", options: {}, price_cents: 1, stock: null }] })],
    ["a component that is a bundle", (ids) => ({ components: [{ variant_id: ids.bundleVariant, quantity: 1 }] })],
    ["an unknown component", () => ({ components: [{ variant_id: 999, quantity: 1 }] })],
    ["the same component twice", (ids) => ({ components: [{ variant_id: ids.tee, quantity: 1 }, { variant_id: ids.tee, quantity: 2 }] })],
    ["a quantity of 0", (ids) => ({ components: [{ variant_id: ids.tee, quantity: 0 }] })],
    ["a quantity above 99", (ids) => ({ components: [{ variant_id: ids.tee, quantity: 100 }] })],
  ];

  it.each(cases)("rejects a bundle with %s with 422", async (_, over) => {
    const tee = await component("tee");
    const inner = await json(await call("POST", "/products", bundle(tee.variantId, { slug: "inner" })));
    const res = await call("POST", "/products", bundle(tee.variantId, { slug: "gift-bad", ...over({ tee: tee.variantId, bundleVariant: inner.variants[0].id }) }));
    expect(res.status).toBe(422);
  });
});

describe("GET /api/catalog/components", () => {
  it("lists simple variants for the bundle editor, without bundles or archived products", async () => {
    const tee = await component("tee");
    await component("old", { status: "archived" });
    await call("POST", "/products", bundle(tee.variantId));
    const list = await json(await call("GET", "/components"));
    expect(list).toEqual([{ variant_id: tee.variantId, name: "tee", options: {}, stock: 5 }]);
  });
});

describe("nested bundles", () => {
  it("refuses to turn a product into a bundle while one of its variants is a component", async () => {
    const tee = await component("tee");
    const mug = await component("mug");
    await call("POST", "/products", bundle(tee.variantId));
    const res = await call("PUT", `/products/${tee.id}`, bundle(mug.variantId, { slug: "tee", name: "tee" }));
    expect(res.status).toBe(422);
    expect(await json(res)).toEqual({ error: "a product used as a component cannot become a bundle" });
  });
});

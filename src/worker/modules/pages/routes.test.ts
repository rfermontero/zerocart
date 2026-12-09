import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../../env";
import { createSession, SESSION_COOKIE } from "../../lib/session";
import { setSetting } from "../../lib/settings";
import pages from "./routes";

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

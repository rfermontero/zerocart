import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../../env";
import { createSession, SESSION_COOKIE } from "../../lib/session";
import catalog from "./routes";

const MB = 1024 * 1024;
let cookie: string;
let productId: number;
let d1Env: Env;

const webp = (size = 64) => {
  const b = new Uint8Array(size);
  b.set(new TextEncoder().encode("RIFF"), 0);
  b.set(new TextEncoder().encode("WEBP"), 8);
  return b;
};
const png = (size = 64) => {
  const b = new Uint8Array(size);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return b;
};

const ORIGIN = "http://localhost";

const call = (method: string, path: string, body?: unknown, e: Env = env, headers: Record<string, string> = {}) =>
  catalog.request(
    path,
    { method, headers: { cookie, ...(method === "GET" ? {} : { origin: ORIGIN }), ...headers }, body: body as BodyInit | undefined },
    e,
  );

const json = async <T = any>(res: Response): Promise<T> => (await res.json()) as T;

const upload = (kind: string, bytes: Uint8Array, query = "width=100&height=50", type = "image/webp", e: Env = env) =>
  call("PUT", `/images/${imageId}/files/${kind}?${query}`, bytes, e, { "content-type": type, "content-length": String(bytes.byteLength) });

let imageId: number;

beforeEach(async () => {
  // R2 is not cleared by the DB reset in test/setup.ts, and image ids get reused
  const stale = await env.IMAGES!.list();
  if (stale.objects.length) await env.IMAGES!.delete(stale.objects.map((o) => o.key));
  await env.DB.prepare("INSERT INTO admins (email, created_at) VALUES (?, ?)").bind("owner@example.com", Date.now()).run();
  cookie = `${SESSION_COOKIE}=${await createSession(env.DB, "owner@example.com")}`;
  const res = await call("POST", "/products", JSON.stringify({
    slug: "tee", name: "Tee", status: "active", vat_rate_bp: 2100,
    variants: [{ sku: "T", options: {}, price_cents: 1, stock: null }],
  }), env, { "content-type": "application/json" });
  productId = (await json(res)).id;
  d1Env = { ...env, IMAGES: undefined };
  imageId = (await json(await call("POST", `/products/${productId}/images`, JSON.stringify({ alt: "front" }), env, { "content-type": "application/json" }))).id;
});

describe("images", () => {
  it("creates an image row per product with increasing positions and 404s for unknown products", async () => {
    const second = await call("POST", `/products/${productId}/images`, JSON.stringify({ alt: "back" }), env, { "content-type": "application/json" });
    expect(await json(second)).toMatchObject({ alt: "back", position: 1 });
    expect((await call("POST", "/products/999/images", JSON.stringify({}), env, { "content-type": "application/json" })).status).toBe(404);
    const product = await json(await call("GET", `/products/${productId}`));
    expect(product.images.map((i: { alt: string }) => i.alt)).toEqual(["front", "back"]);
  });

  it("updates alt text, position and variant, refusing a variant of another product", async () => {
    const variantId = (await json(await call("GET", `/products/${productId}`))).variants[0].id;
    const res = await call("PUT", `/images/${imageId}`, JSON.stringify({ alt: "Front view", position: 5, variant_id: variantId }), env, { "content-type": "application/json" });
    expect(await json(res)).toMatchObject({ alt: "Front view", position: 5, variant_id: variantId });
    const bad = await call("PUT", `/images/${imageId}`, JSON.stringify({ alt: "x", position: 0, variant_id: 999 }), env, { "content-type": "application/json" });
    expect(bad.status).toBe(422);
  });

  it("reports the storage driver", async () => {
    expect(await json(await call("GET", "/storage"))).toEqual({ driver: "r2" });
    expect(await json(await call("GET", "/storage", undefined, d1Env))).toEqual({ driver: "d1" });
  });
});

describe("D1 driver (no IMAGES binding)", () => {
  it("stores the bytes in image_files and serves them back with their content type", async () => {
    const bytes = webp(300);
    const res = await upload("w480", bytes, "width=480&height=240", "image/webp", d1Env);
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ id: imageId, kind: "w480", mime: "image/webp", width: 480, height: 240 });
    const row = await env.DB.prepare("SELECT length(bytes) AS n FROM image_files WHERE image_id = ?").bind(imageId).first<{ n: number }>();
    expect(row?.n).toBe(300);
    const got = await call("GET", `/images/${imageId}/files/w480`, undefined, d1Env);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/webp");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
  });

  it("replaces a file on re-upload", async () => {
    await upload("w480", webp(100), "width=480&height=240", "image/webp", d1Env);
    await upload("w480", webp(200), "width=480&height=240", "image/webp", d1Env);
    const rows = await env.DB.prepare("SELECT length(bytes) AS n FROM image_files WHERE image_id = ?").bind(imageId).all<{ n: number }>();
    expect(rows.results.map((r) => r.n)).toEqual([200]);
  });

  it("accepts exactly 1 MB and rejects one byte more with 413", async () => {
    expect((await upload("w960", webp(MB), "width=960&height=480", "image/webp", d1Env)).status).toBe(200);
    expect((await upload("w960", webp(MB + 1), "width=960&height=480", "image/webp", d1Env)).status).toBe(413);
  });

  it("refuses the original kind, which needs R2", async () => {
    expect((await upload("original", png(), "width=10&height=10", "image/png", d1Env)).status).toBe(422);
  });
});

describe("R2 driver (IMAGES binding)", () => {
  it("writes the object under images/<id>/<kind> and serves it back", async () => {
    const bytes = png(400);
    const res = await upload("original", bytes, "width=800&height=600", "image/png");
    expect(res.status).toBe(200);
    const object = await env.IMAGES!.get(`images/${imageId}/original`);
    expect(new Uint8Array(await object!.arrayBuffer())).toEqual(bytes);
    const got = await call("GET", `/images/${imageId}/files/original`);
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
  });

  it("accepts up to 10 MB and rejects more with 413", async () => {
    expect((await upload("original", png(10 * MB), "width=800&height=600", "image/png")).status).toBe(200);
    expect((await upload("original", png(10 * MB + 1), "width=800&height=600", "image/png")).status).toBe(413);
  });
});

describe("file validation", () => {
  it("requires a Content-Length header with 411", async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(webp());
        controller.close();
      },
    });
    const res = await catalog.request(
      `/images/${imageId}/files/w480?width=10&height=10`,
      { method: "PUT", headers: { cookie, origin: ORIGIN, "content-type": "image/webp" }, body, duplex: "half" } as RequestInit,
      env,
    );
    expect(res.status).toBe(411);
  });

  it("rejects a declared size over the driver limit with 413 before reading the body", async () => {
    const res = await catalog.request(
      `/images/${imageId}/files/w480?width=10&height=10`,
      { method: "PUT", headers: { cookie, origin: ORIGIN, "content-type": "image/webp", "content-length": String(MB + 1) }, body: webp() },
      d1Env,
    );
    expect(res.status).toBe(413);
  });

  it("checks the image exists before anything else", async () => {
    expect((await upload("w480", png(), "width=10&height=10", "image/png")).status).toBe(415);
    const res = await catalog.request(
      "/images/999/files/w480?width=10&height=10",
      { method: "PUT", headers: { cookie, origin: ORIGIN, "content-type": "image/png" }, body: png() },
      env,
    );
    expect(res.status).toBe(404);
  });

  it("requires width and height as positive integers up to 10000", async () => {
    expect((await upload("w480", webp(), "height=10")).status).toBe(422);
    expect((await upload("w480", webp(), "width=0&height=10")).status).toBe(422);
    expect((await upload("w480", webp(), "width=10.5&height=10")).status).toBe(422);
    expect((await upload("w480", webp(), "width=10001&height=10")).status).toBe(422);
  });

  it("rejects an unknown kind", async () => {
    expect((await upload("w999", webp())).status).toBe(404);
  });

  it("only accepts webp for the derived sizes", async () => {
    expect((await upload("w480", png(), "width=10&height=10", "image/png")).status).toBe(415);
  });

  it("checks the bytes match the declared type", async () => {
    expect((await upload("w480", png(), "width=10&height=10", "image/webp")).status).toBe(415);
    expect((await upload("original", new TextEncoder().encode("<svg></svg>"), "width=10&height=10", "image/png")).status).toBe(415);
  });

  it("returns 404 for a missing file and for an unknown image", async () => {
    expect((await call("GET", `/images/${imageId}/files/w480`)).status).toBe(404);
    expect((await call("GET", "/images/999/files/w480")).status).toBe(404);
  });
});

describe("delete image", () => {
  it("removes the row, its files and the R2 objects", async () => {
    await upload("w480", webp(), "width=480&height=240");
    await upload("original", png(), "width=800&height=600", "image/png");
    expect((await call("DELETE", `/images/${imageId}`)).status).toBe(200);
    expect(await env.IMAGES!.get(`images/${imageId}/original`)).toBeNull();
    expect((await call("GET", `/images/${imageId}/files/w480`)).status).toBe(404);
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM images WHERE id = ?").bind(imageId).first<{ n: number }>();
    expect(rows?.n).toBe(0);
    expect((await call("DELETE", `/images/${imageId}`)).status).toBe(404);
  });
});

it("file endpoints require an admin session", async () => {
  const res = await catalog.request(`/images/${imageId}/files/w480`, {}, env);
  expect(res.status).toBe(401);
});

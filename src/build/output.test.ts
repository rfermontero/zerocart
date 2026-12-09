import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSite } from "./site";

const fixture = (...parts: string[]) => join(import.meta.dirname, "../../test/fixtures", ...parts);
let dir: string;
let out: string;
let publicDir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "zc-out-"));
  out = join(dir, "site");
  publicDir = join(dir, "public");
  await mkdir(publicDir);
  await writeFile(join(publicDir, "_headers"), "/admin/*\n  Content-Security-Policy: default-src 'self'\n  X-Frame-Options: DENY\n");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const build = (overrides: Partial<Parameters<typeof buildSite>[0]> = {}) =>
  buildSite({ themeDir: fixture("theme"), outDir: out, publicDir, data: fixture("data/site.json"), ...overrides });

// The CSP meta of a built page, and the page HTML.
async function pageWithCsp(path: string): Promise<{ html: string; csp: string }> {
  const html = await readFile(join(out, path), "utf8");
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/)?.[1];
  expect(csp).toBeDefined();
  return { html, csp: csp! };
}

const headerPaths = async () =>
  (await readFile(join(out, "_headers"), "utf8")).split("\n").filter((line) => line.startsWith("/"));

describe("CSP", () => {
  it("allows exactly the inline scripts of each page, by hash", async () => {
    await build();
    const { html, csp } = await pageWithCsp("index.html");
    const inline = [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
    expect(inline.length).toBeGreaterThan(0);
    for (const body of inline) {
      expect(csp).toContain(`'sha256-${createHash("sha256").update(body).digest("base64")}'`);
    }
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("https://challenges.cloudflare.com");
  });

  it("puts the CSP meta first in head, on storefront and 404 pages alike", async () => {
    await build();
    for (const path of ["index.html", "products/camiseta-azul/index.html", "404.html"]) {
      const html = await readFile(join(out, path), "utf8");
      expect(html).toMatch(/<head[^>]*>\s*<meta http-equiv="Content-Security-Policy"/);
    }
  });

  it("keeps _headers to a small constant set of rules, with no per-page CSP", async () => {
    await build();
    expect(await headerPaths()).toEqual(["/admin/*", "/*", "/assets/*", "/media/*"]);
    expect(await readFile(join(out, "_headers"), "utf8")).not.toContain("script-src");
  });

  it("keeps the admin rules from public/_headers and sets the global headers", async () => {
    await build();
    const headers = await readFile(join(out, "_headers"), "utf8");
    expect(headers.startsWith("/admin/*\n  Content-Security-Policy: default-src 'self'\n  X-Frame-Options: DENY")).toBe(true);
    expect(headers).toContain("/*\n  Content-Security-Policy: frame-ancestors 'none'\n  X-Content-Type-Options: nosniff");
    expect(headers).toContain("/assets/*\n  Cache-Control: public, max-age=31536000, immutable");
    expect(headers).toContain("/media/*\n  Cache-Control: public, max-age=31536000, immutable");
  });
});

describe("site output", () => {
  it("writes a sitemap with product and category URLs but not cart, and a robots.txt", async () => {
    await build();
    const sitemap = await readFile(join(out, "sitemap.xml"), "utf8");
    expect(sitemap).toContain("<loc>https://shop.example/products/camiseta-azul</loc>");
    expect(sitemap).toContain("<loc>https://shop.example/categories/camisetas</loc>");
    expect(sitemap).not.toContain("/cart");
    expect(await readFile(join(out, "robots.txt"), "utf8")).toContain("Sitemap: https://shop.example/sitemap.xml");
  });

  it("writes redirects as 301 lines", async () => {
    await build();
    expect(await readFile(join(out, "_redirects"), "utf8")).toContain("/viejo /products/camiseta-azul 301");
  });

  it("never touches admin/ and removes stale storefront files", async () => {
    await mkdir(join(out, "admin"), { recursive: true });
    await writeFile(join(out, "admin", "index.html"), "admin shell");
    await writeFile(join(out, "stale.txt"), "old");
    await build();
    expect(await readFile(join(out, "admin", "index.html"), "utf8")).toBe("admin shell");
    expect(existsSync(join(out, "stale.txt"))).toBe(false);
  });

  it("warns, but does not fail, when a page is over its budget", async () => {
    const theme = join(dir, "theme");
    await cp(fixture("theme"), theme, { recursive: true });
    const config = JSON.parse(await readFile(join(theme, "theme.json"), "utf8"));
    config.budget = { page_js_kb: 0, page_total_kb: 1024 };
    await writeFile(join(theme, "theme.json"), JSON.stringify(config));
    const report = await build({ themeDir: theme });
    expect(report.warnings.some((w) => w.includes("JavaScript is"))).toBe(true);
  });

  it("fails when an image does not match its recorded checksum", async () => {
    const data = JSON.parse(await readFile(fixture("data/site.json"), "utf8"));
    data.image_files[0].sha256 = "0".repeat(64);
    await mkdir(join(dir, "data"));
    await writeFile(join(dir, "data", "site.json"), JSON.stringify(data));
    await cp(fixture("data/images"), join(dir, "data", "images"), { recursive: true });
    await expect(build({ data: join(dir, "data", "site.json") })).rejects.toThrow("checksum mismatch");
  });
});

describe("store repos get the zerocart admin and client", () => {
  // A stand-in for the zerocart package: its prebuilt admin and client, and its admin headers.
  async function makePackage(): Promise<string> {
    const pkg = await mkdtemp(join(tmpdir(), "zc-pkg-"));
    await mkdir(join(pkg, "dist", "site", "admin"), { recursive: true });
    await mkdir(join(pkg, "dist", "site", "_zc"), { recursive: true });
    await mkdir(join(pkg, "public"), { recursive: true });
    await writeFile(join(pkg, "dist", "site", "admin", "index.html"), '<!doctype html><title>Admin</title><script type="module" src="./app.js"></script>\n');
    await writeFile(join(pkg, "dist", "site", "admin", "app.js"), 'console.log("admin");\n');
    await writeFile(join(pkg, "dist", "site", "_zc", "zc.js"), 'console.log("zc");\n');
    await writeFile(join(pkg, "public", "_headers"), "/admin/*\n  Content-Security-Policy: default-src 'self'\n  X-Frame-Options: DENY\n");
    return pkg;
  }

  it("copies the package's admin, _zc and admin headers into the output", async () => {
    const packageDir = await makePackage();
    try {
      await build({ packageDir, publicDir: join(dir, "store-public") });
      expect(await readFile(join(out, "admin", "index.html"), "utf8")).toContain("<title>Admin</title>");
      expect(existsSync(join(out, "admin", "app.js"))).toBe(true);
      expect(await readFile(join(out, "_zc", "zc.js"), "utf8")).toContain("zc");
      expect((await readFile(join(out, "_headers"), "utf8")).startsWith("/admin/*\n  Content-Security-Policy: default-src 'self'\n  X-Frame-Options: DENY")).toBe(true);
    } finally {
      await rm(packageDir, { recursive: true, force: true });
    }
  });

  it("replaces an older admin build instead of mixing it with the new one", async () => {
    const packageDir = await makePackage();
    try {
      await mkdir(join(out, "admin"), { recursive: true });
      await writeFile(join(out, "admin", "stale.js"), "old admin");
      await build({ packageDir, publicDir: join(dir, "store-public") });
      expect(existsSync(join(out, "admin", "stale.js"))).toBe(false);
      expect(await readFile(join(out, "admin", "index.html"), "utf8")).toContain("<title>Admin</title>");
    } finally {
      await rm(packageDir, { recursive: true, force: true });
    }
  });

  it("fails with a clear error when the admin was not built", async () => {
    await expect(build({ packageDir: dir })).rejects.toThrow("run npm run build:admin");
  });
});

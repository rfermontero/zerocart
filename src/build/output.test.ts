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

// The CSP line of the rule whose path is exactly `path`.
async function cspFor(path: string): Promise<string> {
  const lines = (await readFile(join(out, "_headers"), "utf8")).split("\n");
  const at = lines.indexOf(path);
  expect(at).toBeGreaterThan(-1);
  return lines[at + 1].trim();
}

describe("CSP", () => {
  it("allows exactly the inline scripts of each page, by hash", async () => {
    await build();
    const html = await readFile(join(out, "index.html"), "utf8");
    const inline = [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
    expect(inline.length).toBeGreaterThan(0);
    const csp = await cspFor("/");
    for (const body of inline) {
      expect(csp).toContain(`'sha256-${createHash("sha256").update(body).digest("base64")}'`);
    }
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("https://challenges.cloudflare.com");
  });

  it("gives clean-URL pages a rule with a trailing slash", async () => {
    await build();
    expect(await cspFor("/products/camiseta-azul/")).toContain("script-src 'self'");
    expect(await cspFor("/404.html")).toContain("script-src 'self'");
  });

  it("keeps the admin rules from public/_headers and adds the cache rules", async () => {
    await build();
    const headers = await readFile(join(out, "_headers"), "utf8");
    expect(headers.startsWith("/admin/*\n  Content-Security-Policy: default-src 'self'\n  X-Frame-Options: DENY")).toBe(true);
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

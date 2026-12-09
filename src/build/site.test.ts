import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSite } from "./site";

const fixture = (...parts: string[]) => join(import.meta.dirname, "../../test/fixtures", ...parts);
let dir: string;
let out: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "zc-site-"));
  out = join(dir, "site");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const build = (overrides: Partial<Parameters<typeof buildSite>[0]> = {}) =>
  buildSite({
    themeDir: fixture("theme"),
    outDir: out,
    publicDir: join(dir, "no-public"),
    data: fixture("data/site.json"),
    ...overrides,
  });
const page = (path: string) => readFile(join(out, path, "index.html"), "utf8");

describe("buildSite rendering", () => {
  it("renders the home sections, product, category and fixed pages from the export", async () => {
    const report = await build();
    expect(report.pages).toBe(11);

    expect(await page("")).toContain("<h2>Hola</h2>");
    expect(await page("products/camiseta-azul")).toMatch(/<h1>Camiseta azul<\/h1>[\s\S]*12,50\s€/);
    expect(await page("categories/camisetas")).toContain('href="/products/camiseta-azul"');
    expect(await page("products")).toContain("Todos los productos");
    expect(await page("cart")).toContain("Carrito");
    expect(await page("checkout/success")).toContain("success");
    expect(await page("aviso-legal")).toContain("Texto legal");
    expect(await readFile(join(out, "404.html"), "utf8")).toContain("No encontrado");
  });

  it("escapes untrusted product text", async () => {
    await build();
    const html = await page("products/trampa");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<script>alert(2)");
  });

  it("resolves an image custom field to its media URL", async () => {
    await build();
    const html = await page("products/camiseta-azul");
    expect(html).toMatch(/<img class="photo" src="\/media\/[0-9a-f]{12}\/1-w480\.webp"/);
  });

  it("refuses to build into the working directory", async () => {
    await expect(build({ outDir: process.cwd() })).rejects.toThrow("refusing to build");
  });
});

import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSite, inlineScripts, withSuccessRoute } from "./site";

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

describe("generated URLs", () => {
  let tmp: string;
  const data = async (edit: (d: any) => void) => {
    const exp = JSON.parse(await readFile(fixture("data/site.json"), "utf8"));
    edit(exp);
    await mkdir(join(tmp, "data", "images"), { recursive: true });
    await writeFile(join(tmp, "data", "site.json"), JSON.stringify(exp));
    await cp(fixture("data/images"), join(tmp, "data", "images"), { recursive: true });
    return join(tmp, "data", "site.json");
  };
  const build = async (edit: (d: any) => void, themeDir = fixture("theme")) =>
    buildSite({ themeDir, outDir: join(tmp, "site"), publicDir: join(tmp, "none"), data: await data(edit) });

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "zc-urls-"));
  });
  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it.each(["admin", "api", "_zc", "assets", "media"])("refuses a page that would live under /%s", async (slug) => {
    await expect(build((d) => (d.pages[0].slug = slug))).rejects.toThrow("reserved");
  });

  it("refuses a redirect whose source is a reserved path", async () => {
    await expect(build((d) => (d.redirects = [{ from_path: "/api/x", to_path: "/cart" }]))).rejects.toThrow("reserved");
  });

  it.each([
    ["javascript:alert(1)", "javascript:alert(1)"],
    ["data:text/html,x", "data:text/html,x"],
    ["//evil.example/x", "//evil.example/x"],
    ["/\\evil.example", "/\\evil.example"],
  ])("drops the unsafe menu link %s", async (_label, value) => {
    const warnings = (await build((d) => (d.settings.menus.header = [{ label: "x", type: "url", value }]))).warnings;
    expect(warnings.some((w) => w.includes("menu"))).toBe(true);
    expect(await readFile(join(tmp, "site", "index.html"), "utf8")).not.toContain(value);
  });

  it("keeps https and single-slash relative menu links", async () => {
    await build((d) => (d.settings.menus.header = [{ label: "Web", type: "url", value: "https://otra.example/x" }, { label: "Local", type: "url", value: "/cart" }]));
    const html = await readFile(join(tmp, "site", "index.html"), "utf8");
    expect(html).toContain('href="https://otra.example/x"');
    expect(html).toContain('href="/cart"');
  });

  it("drops redirects with wildcards, placeholders or double slashes, and unsafe targets", async () => {
    const report = await build(
      (d) =>
        (d.redirects = [
          { from_path: "/a/*", to_path: "/cart" },
          { from_path: "/b/:id", to_path: "/cart" },
          { from_path: "//c", to_path: "/cart" },
          { from_path: "/d", to_path: "javascript:alert(1)" },
          { from_path: "/e", to_path: "https://otra.example/e" },
        ]),
    );
    const redirects = await readFile(join(tmp, "site", "_redirects"), "utf8");
    expect(redirects.trim()).toBe("/e https://otra.example/e 301");
    expect(report.warnings.filter((w) => w.includes("redirect")).length).toBe(4);
  });

  it("warns above 2000 redirects", async () => {
    const many = Array.from({ length: 2001 }, (_, i) => ({ from_path: `/r${i}`, to_path: "/cart" }));
    const report = await build((d) => (d.redirects = many));
    expect(report.warnings.some((w) => w.includes("2000"))).toBe(true);
  });

  it("falls back to page.liquid, with a warning, for an unsafe or missing page template", async () => {
    const report = await build((d) => (d.pages[0].template = "../layout"));
    expect(report.warnings.some((w) => w.includes("template"))).toBe(true);
    expect(await readFile(join(tmp, "site", "aviso-legal", "index.html"), "utf8")).toContain("Texto legal");
    const missing = await build((d) => (d.pages[0].template = "legal"));
    expect(missing.warnings.some((w) => w.includes("legal"))).toBe(true);
  });
});

describe("SEO context", () => {
  it("exposes the canonical URL and the entity's SEO title and description", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "zc-seo-"));
    try {
      const exp = JSON.parse(await readFile(fixture("data/site.json"), "utf8"));
      exp.products[0].seo_title = "Camiseta azul | Tienda";
      exp.products[0].seo_description = "Algodón 100 %";
      await mkdir(join(tmp, "data", "images"), { recursive: true });
      await writeFile(join(tmp, "data", "site.json"), JSON.stringify(exp));
      await cp(fixture("data/images"), join(tmp, "data", "images"), { recursive: true });
      await buildSite({ themeDir: fixture("theme"), outDir: join(tmp, "site"), publicDir: join(tmp, "none"), data: join(tmp, "data", "site.json") });
      const html = await readFile(join(tmp, "site", "products", "camiseta-azul", "index.html"), "utf8");
      expect(html).toContain("<title>Camiseta azul | Tienda</title>");
      expect(html).toContain('<meta name="description" content="Algodón 100 %">');
      expect(html).toContain('<link rel="canonical" href="https://shop.example/products/camiseta-azul">');
      const home = await readFile(join(tmp, "site", "index.html"), "utf8");
      expect(home).toContain("<title>Tienda de prueba</title>");
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});

describe("json_script", () => {
  it("writes JSON-LD values with < > & escaped, unescaped as HTML", async () => {
    await buildSite({ themeDir: fixture("theme"), outDir: out, publicDir: join(dir, "none"), data: fixture("data/site.json") });
    const html = await readFile(join(out, "products", "trampa", "index.html"), "utf8");
    expect(html).toContain('"description":"\\u003cscript\\u003ealert(2)\\u003c/script\\u003e"');
    expect(html).not.toContain("alert(2)</script>");
  });
});

describe("inlineScripts", () => {
  it("hashes inline scripts, including ones with a data-src attribute, and skips external ones", () => {
    expect(inlineScripts('<script data-src="a.js">x</script><script src="a.js"></script><script type="module">y</script>')).toEqual(["x", "y"]);
  });
});

describe("image theme settings", () => {
  it("resolves an image setting to the image in Liquid", async () => {
    await buildSite({ themeDir: fixture("theme"), outDir: out, publicDir: join(dir, "none"), data: fixture("data/site.json") });
    expect(await page("")).toMatch(/<img class="hero-image" src="\/media\/[0-9a-f]{12}\/1-w480\.webp"/);
  });
});

describe("pages and the age gate", () => {
  let tmp: string;
  const build = async (edit: (d: any) => void) => {
    const exp = JSON.parse(await readFile(fixture("data/site.json"), "utf8"));
    edit(exp);
    await mkdir(join(tmp, "data", "images"), { recursive: true });
    await writeFile(join(tmp, "data", "site.json"), JSON.stringify(exp));
    await cp(fixture("data/images"), join(tmp, "data", "images"), { recursive: true });
    return buildSite({ themeDir: fixture("theme"), outDir: join(tmp, "site"), publicDir: join(tmp, "none"), data: join(tmp, "data", "site.json") });
  };
  const html = (path: string) => readFile(join(tmp, "site", path, "index.html"), "utf8");

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "zc-pages-"));
  });
  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it("renders a page's Markdown, and raw HTML in it stays escaped", async () => {
    await build((d) => (d.pages[0].body_md = "## Título\n\n**Negrita** <script>alert(1)</script> [x](javascript:alert(1))"));
    const page = await html("aviso-legal");
    expect(page).toContain("<h2>Título</h2>");
    expect(page).toContain("<strong>Negrita</strong>");
    expect(page).not.toContain("<script>alert(1)");
    expect(page).not.toContain("href=\"javascript:");
  });

  it("marks the html element when the age gate is on", async () => {
    await build((d) => (d.settings.store = { ...d.settings.store, age_gate: true, min_age: 21 }));
    const tag = await html("");
    expect(tag).toContain('<html lang="es"');
    expect(tag).toContain('data-zc-age-gate="1"');
    expect(tag).toContain('data-zc-min-age="21"');
  });

  it("refuses to tag a layout without an html element", () => {
    expect(() => withSuccessRoute("<body></body>", "/checkout/success")).toThrow("the layout has no <html>");
  });

  it("tells zc.js the checkout success route, default or customised", async () => {
    await build(() => {});
    expect(await html("")).toContain('data-zc-success="/checkout/success"');
    await build((d) => (d.settings.routes = { checkout_success: "/gracias" }));
    expect(await html("")).toContain('data-zc-success="/gracias"');
  });

  it("leaves the html element alone when the age gate is off", async () => {
    await build((d) => (d.settings.store = { ...d.settings.store, age_gate: false }));
    expect(await html("")).not.toContain("data-zc-age-gate");
  });
});

import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSite } from "./site";

const root = join(import.meta.dirname, "../..");
const fixtureData = join(root, "test/fixtures/data");
let tmp: string;
let out: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "zc-default-"));
  out = join(tmp, "site");
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

// Builds the default theme from the fixture export; `edit` changes the export first.
async function build(edit?: (exp: any) => void) {
  let data = join(fixtureData, "site.json");
  if (edit) {
    const exp = JSON.parse(await readFile(data, "utf8"));
    edit(exp);
    await mkdir(join(tmp, "data", "images"), { recursive: true });
    await cp(join(fixtureData, "images"), join(tmp, "data", "images"), { recursive: true });
    data = join(tmp, "data", "site.json");
    await writeFile(data, JSON.stringify(exp));
  }
  return buildSite({ themeDir: join(root, "themes/default"), outDir: out, publicDir: join(tmp, "none"), data });
}
const html = (path: string) => readFile(join(out, path, "index.html"), "utf8");

describe("default theme", () => {
  it("renders every route with the fixture catalog", async () => {
    const report = await build();
    expect(report.warnings).toEqual([]);
    for (const path of ["", "products", "products/camiseta-azul", "categories/camisetas", "cart", "checkout", "checkout/success", "checkout/cancel", "aviso-legal"]) {
      expect(await html(path), path).toContain("<main");
    }
    expect(await readFile(join(out, "404.html"), "utf8")).toContain("Page not found");
  });

  it("renders a page's Markdown body as HTML", async () => {
    await build((exp) => (exp.pages[0].body_md = "## Plazos\n\n**Envío** en 48 h"));
    const page = await html("aviso-legal");
    expect(page).toContain("<h2>Plazos</h2>");
    expect(page).toContain("<strong>Envío</strong>");
    expect(page).not.toContain("## Plazos");
  });

  it("sets the document language from the theme's lang setting, default en", async () => {
    await build();
    expect(await html("")).toContain('<html lang="en"');
    await build((exp) => (exp.settings["theme.settings"] = { lang: "es" }));
    expect(await html("")).toContain('<html lang="es"');
  });

  it("gives every page a CSP meta tag and no inline event handlers", async () => {
    await build();
    for (const path of ["", "products", "products/camiseta-azul", "cart", "checkout", "checkout/success"]) {
      const page = await html(path);
      expect(page, path).toContain('http-equiv="Content-Security-Policy"');
      expect(page, path).not.toMatch(/<[^>]*\son[a-z]+\s*=/i);
      expect(page, path).not.toContain("javascript:");
    }
  });

  it("product page: variant select, stock badge and add-to-cart on the first variant", async () => {
    await build();
    const page = await html("products/camiseta-azul");
    expect(page).toContain('<select id="variant" name="variant" data-zc-variant>');
    expect(page).toContain('data-zc-stock="1"');
    expect(page).toContain('data-zc-add="1"');
    expect(page).toContain("12,50");
    expect(page).toContain('"@type":"Product"');
  });

  it("checkout form posts the fields POST /api/checkout expects and loads Turnstile only there", async () => {
    await build();
    const checkout = await html("checkout");
    for (const name of ["customer.name", "customer.email", "address.line1", "address.city", "address.postal_code", "address.country", "accept_terms"]) {
      expect(checkout, name).toContain(`name="${name}"`);
    }
    expect(checkout).toContain("data-zc-checkout");
    expect(await html("cart")).not.toContain("turnstile");
    expect(await html("")).not.toContain("turnstile/v0/api.js");
    expect(await html("checkout/success")).not.toContain("data-zc-checkout");
    expect(await html("checkout/success")).toContain("data-zc-order");
  });

  it("puts a restricted product's minimum age in the catalog the cart reads", async () => {
    await build((exp) => (exp.products[0].min_age = 18));
    const catalog = JSON.parse((await html("cart")).match(/id="zc-catalog">([\s\S]*?)<\/script>/)![1]);
    expect(catalog.find((e: { id: number }) => e.id === 1)).toMatchObject({ name: "Camiseta azul", minAge: 18, price: 1250 });
    expect(catalog.find((e: { id: number }) => e.id === 2).minAge).toBeNull();
  });

  it("keeps its own JavaScript small", async () => {
    const report = await build();
    expect(report.warnings.filter((w) => w.includes("JavaScript"))).toEqual([]);
  });
});

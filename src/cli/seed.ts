import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync, crc32 } from "node:zlib";
import { runWrangler, queryLocal } from "./wrangler";

const now = 1767225600000;
const q = (value: unknown) => (value === null ? "NULL" : `'${String(value).replace(/'/g, "''")}'`);
const json = (value: unknown) => q(JSON.stringify(value));

// A solid-colour PNG: a few hundred bytes, enough to exercise the image pipeline.
export function png(size: number, [r, g, b]: number[]): Buffer {
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) row.set([r, g, b], 1 + x * 3);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB, no interlace
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const CATEGORIES = [
  { id: 1, slug: "clothing", name: "Clothing", position: 0 },
  { id: 2, slug: "home", name: "Home", position: 1 },
];

// Products with variants, stock (null = untracked) and one age-restricted product for the age checkbox.
const PRODUCTS = [
  { id: 1, slug: "classic-tee", name: "Classic tee", description: "Soft cotton tee.", category: 1, min_age: null, color: [70, 130, 180],
    variants: [
      { sku: "TEE-S", options: { size: "S" }, price: 2500, stock: 10 },
      { sku: "TEE-M", options: { size: "M" }, price: 2500, stock: 3 },
      { sku: "TEE-L", options: { size: "L" }, price: 2600, stock: 0 },
    ] },
  { id: 2, slug: "ceramic-mug", name: "Ceramic mug", description: "350 ml, dishwasher safe.", category: 2, min_age: null, color: [205, 133, 63],
    variants: [
      { sku: "MUG-W", options: { colour: "white" }, price: 1200, stock: null },
      { sku: "MUG-B", options: { colour: "black" }, price: 1200, stock: 5 },
    ] },
  { id: 3, slug: "canvas-tote", name: "Canvas tote", description: "Heavy cotton canvas.", category: 2, min_age: null, color: [120, 160, 90],
    variants: [{ sku: "TOTE", options: {}, price: 1800, stock: 25 }] },
  { id: 4, slug: "sample-wine", name: "Sample wine", description: "Adults only.", category: 2, min_age: 18, color: [128, 0, 32],
    variants: [{ sku: "WINE", options: {}, price: 1500, stock: 6 }] },
];

const SETTINGS = {
  store: { name: "Sample store", currency: "EUR", url: "http://localhost:8787" },
  "payments.manual": [
    { id: "bank-transfer", name: "Bank transfer", instructions_md: "Transfer **{{ order.total }}** to IBAN ES00 0000 0000 0000 0000 0000, quoting {{ order.number }}.", surcharge_cents: 0, enabled: true },
  ],
  "shipping.rates": [{ id: "standard", name: "Standard shipping", countries: ["ES"], price_cents: 500, free_over_cents: 5000 }],
  "checkout.options": { expiry_days: 3, terms_page_slug: "terms" },
  "theme.home_sections": [
    { type: "hero", settings: { title: "Welcome to the sample store" } },
    { type: "product_grid", settings: { title: "New arrivals", limit: 8 } },
    { type: "text_block", settings: { title: "About", text: "This store runs on Zerocart." } },
  ],
};

const PAGES = [
  { id: 1, slug: "terms", title: "Terms and conditions", body_md: "Sample terms. Replace this text with your own." },
  { id: 2, slug: "about", title: "About us", body_md: "A sample page." },
];

// The SQL assumes an empty catalog (fixed ids); seedCommand checks that before running it.
export function seedSql(): string {
  const out: string[] = [];
  for (const c of CATEGORIES) out.push(`INSERT INTO categories (id, slug, name, position) VALUES (${c.id}, ${q(c.slug)}, ${q(c.name)}, ${c.position});`);
  let variantId = 0;
  let imageId = 0;
  for (const p of PRODUCTS) {
    out.push(
      `INSERT INTO products (id, slug, name, description, status, kind, vat_rate_bp, min_age, custom, created_at, updated_at) VALUES (${p.id}, ${q(p.slug)}, ${q(p.name)}, ${q(p.description)}, 'active', 'simple', 2100, ${p.min_age ?? "NULL"}, '{}', ${now}, ${now});`,
    );
    out.push(`INSERT INTO product_categories (product_id, category_id) VALUES (${p.id}, ${p.category});`);
    p.variants.forEach((v, position) => {
      variantId++;
      out.push(
        `INSERT INTO variants (id, product_id, sku, options, price_cents, stock, position) VALUES (${variantId}, ${p.id}, ${q(v.sku)}, ${json(v.options)}, ${v.price}, ${v.stock ?? "NULL"}, ${position});`,
      );
    });
    imageId++;
    out.push(`INSERT INTO images (id, product_id, variant_id, alt, position) VALUES (${imageId}, ${p.id}, NULL, ${q(`${p.name}, front`)}, 0);`);
    for (const size of [480, 960]) {
      const bytes = png(size, p.color);
      const sha = createHash("sha256").update(bytes).digest("hex");
      out.push(
        `INSERT INTO image_files (image_id, kind, mime, width, height, sha256, bytes) VALUES (${imageId}, ${q(`w${size}`)}, 'image/png', ${size}, ${size}, '${sha}', X'${bytes.toString("hex")}');`,
      );
    }
  }
  for (const page of PAGES) {
    out.push(`INSERT INTO pages (id, slug, title, body_md, template, status, updated_at) VALUES (${page.id}, ${q(page.slug)}, ${q(page.title)}, ${q(page.body_md)}, NULL, 'published', ${now});`);
  }
  for (const [key, value] of Object.entries(SETTINGS)) out.push(`INSERT INTO settings (key, value) VALUES (${q(key)}, ${json(value)});`);
  return out.join("\n") + "\n";
}

// Seeds the local D1 only: it refuses to touch a database that already has products.
export async function seed(): Promise<number> {
  const migrated = await runWrangler(["d1", "migrations", "apply", "DB", "--local"]);
  if (migrated !== 0) return migrated;
  const [{ n }] = await queryLocal<{ n: number }>("SELECT COUNT(*) AS n FROM products");
  if (n > 0) {
    console.error("error: the local database already has products; delete .wrangler/state to start over, then run seed again");
    return 1;
  }
  const dir = await mkdtemp(join(tmpdir(), "zc-seed-"));
  try {
    const file = join(dir, "seed.sql");
    await writeFile(file, seedSql());
    const code = await runWrangler(["d1", "execute", "DB", "--local", "--file", file]);
    if (code === 0) console.log("seeded the local database: 4 products, 2 categories, 2 pages");
    return code;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

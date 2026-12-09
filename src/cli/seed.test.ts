import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { seedSql } from "./seed";

const migrations = join(import.meta.dirname, "../../migrations");

// node:sqlite stands in for D1 here: the same SQLite schema, so the seed must run against the real migrations.
function seededDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) db.exec(readFileSync(join(migrations, file), "utf8"));
  db.exec(seedSql());
  return db;
}

describe("seedSql", () => {
  it("fills the catalog, pages and settings the storefront needs", () => {
    const db = seededDb();
    const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    expect(count("products")).toBeGreaterThanOrEqual(3);
    expect(count("variants")).toBeGreaterThan(count("products"));
    expect(count("categories")).toBeGreaterThanOrEqual(1);
    expect(count("pages")).toBeGreaterThanOrEqual(1);
    expect(count("settings")).toBeGreaterThanOrEqual(4);
    expect(db.prepare("SELECT COUNT(*) AS n FROM products WHERE min_age IS NOT NULL").get()).toEqual({ n: 1 });
  });

  it("stores image files whose checksum matches their bytes", () => {
    const db = seededDb();
    const files = db.prepare("SELECT sha256, bytes, mime FROM image_files").all() as { sha256: string; bytes: Uint8Array; mime: string }[];
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(file.mime).toBe("image/png");
      expect(createHash("sha256").update(file.bytes).digest("hex")).toBe(file.sha256);
    }
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// wrangler.jsonc has // comments; JSON.parse needs them gone.
const config = JSON.parse(
  readFileSync(join(import.meta.dirname, "../../wrangler.jsonc"), "utf8").replace(/^\s*\/\/.*$/gm, ""),
);

describe("wrangler.jsonc assets", () => {
  it("serves the storefront's 404 page for unknown paths", () => {
    expect(config.assets.not_found_handling).toBe("404-page");
  });
});

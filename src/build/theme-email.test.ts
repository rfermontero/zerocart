import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emailBrand, readTheme } from "./site";

const themeWith = (email: unknown, logo?: string) => {
  const dir = mkdtempSync(join(tmpdir(), "zc-email-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "assets", "logo.png"), "PNG-BYTES");
  writeFileSync(join(dir, "theme.json"), JSON.stringify({ settings: [], sections: [], product_fields: [], email: logo ? { ...(email as object), logo } : email }));
  return dir;
};

describe("theme email block", () => {
  it("resolves email.logo to the absolute hashed asset URL on the store", async () => {
    const dir = themeWith({ colors: { accent: "#c9a227" } }, "logo.png");
    const theme = await readTheme(dir);
    const hash = createHash("sha256").update("PNG-BYTES").digest("hex").slice(0, 8);
    expect(await emailBrand(theme, dir, "https://shop.example.com/")).toEqual({
      colors: { accent: "#c9a227" },
      logo_url: `https://shop.example.com/assets/logo.${hash}.png`,
    });
  });

  it("keeps the brand without a logo and passes tokens through the schema", async () => {
    const dir = themeWith({ radius: 12 });
    const theme = await readTheme(dir);
    expect(theme.schema.email).toEqual({ radius: 12 });
    expect(await emailBrand(theme, dir, "https://shop.example.com")).toEqual({ radius: 12 });
  });

  it("refuses a logo outside assets/, a missing file and an unknown token", async () => {
    await expect(readTheme(themeWith({}, "../secret.png"))).rejects.toThrow("email.logo");
    const missing = themeWith({}, "nope.png");
    await expect(emailBrand(await readTheme(missing), missing, "https://shop.example.com")).rejects.toThrow("not in assets");
    await expect(readTheme(themeWith({ logo_url: "http://x.example.com/a.png" }))).rejects.toThrow("logo_url");
    await expect(readTheme(themeWith({ borderz: 1 }))).rejects.toThrow("not a brand token");
  });
});

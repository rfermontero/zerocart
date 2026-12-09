import { existsSync, readdirSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSite } from "./site";

const fixture = (...parts: string[]) => join(import.meta.dirname, "../../test/fixtures", ...parts);
let dir: string;
let out: string;
let theme: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "zc-assets-"));
  out = join(dir, "site");
  theme = join(dir, "theme");
  await cp(fixture("theme"), theme, { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const build = () => buildSite({ themeDir: theme, outDir: out, publicDir: join(dir, "none"), data: fixture("data/site.json") });
const indexHtml = () => readFile(join(out, "index.html"), "utf8");

describe("theme assets", () => {
  it("bundles entry points with content-hashed names that the pages reference", async () => {
    await build();
    const html = await indexHtml();
    const css = html.match(/\/assets\/app\.([0-9a-f]{8})\.css/)?.[0];
    const js = html.match(/\/assets\/app\.([0-9a-f]{8})\.js/)?.[0];
    expect(css && existsSync(join(out, css))).toBe(true);
    expect(js && existsSync(join(out, js))).toBe(true);
    expect(await readFile(join(out, js!), "utf8")).toContain("classList");
  });

  it("names change when the content changes", async () => {
    await build();
    const first = (await indexHtml()).match(/app\.[0-9a-f]{8}\.css/)?.[0];
    await writeFile(join(theme, "assets", "app.css"), "body { color: #222; }\n");
    await build();
    const second = (await indexHtml()).match(/app\.[0-9a-f]{8}\.css/)?.[0];
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
  });

  it("copies other assets under a hashed name", async () => {
    await build();
    expect(readdirSync(join(out, "assets", "svg")).some((f) => /^arrow\.[0-9a-f]{8}\.svg$/.test(f))).toBe(true);
  });

  it("inlines an svg with the svg tag", async () => {
    await build();
    expect(await indexHtml()).toContain('<path d="M0 5h10"/>');
  });

  it("fails the build when a page asks for an asset that does not exist", async () => {
    const layout = join(theme, "templates", "layout.liquid");
    await writeFile(layout, (await readFile(layout, "utf8")).replace("'app.css'", "'missing.css'"));
    await expect(build()).rejects.toThrow("asset not found: missing.css");
  });
});

import { createServer } from "node:http";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "./main";

const fixture = (...parts: string[]) => join(import.meta.dirname, "../../test/fixtures", ...parts);
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "zc-cli-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const root = join(import.meta.dirname, "../..");

describe("zerocart new-theme", () => {
  it("copies the default theme into a new folder", async () => {
    const target = join(dir, "my-theme", "nested");
    expect(await main(["new-theme", target], {}, root)).toBe(0);
    expect(JSON.parse(await readFile(join(target, "theme.json"), "utf8")).name).toBe("default");
    expect(await readFile(join(target, "templates", "layout.liquid"), "utf8")).toContain("<html");
  });

  it("copies into an existing empty folder", async () => {
    expect(await main(["new-theme", dir], {}, root)).toBe(0);
    expect(await readFile(join(dir, "theme.json"), "utf8")).toContain('"settings"');
  });

  it("refuses a folder that is not empty and leaves it untouched", async () => {
    await writeFile(join(dir, "keep.txt"), "mine");
    expect(await main(["new-theme", dir], {}, root)).toBe(1);
    expect(await readdir(dir)).toEqual(["keep.txt"]);
  });

  it("refuses a file path with a clean error and leaves the file alone", async () => {
    const file = join(dir, "theme.txt");
    await writeFile(file, "mine");
    expect(await main(["new-theme", file], {}, root)).toBe(1);
    expect(await readFile(file, "utf8")).toBe("mine");
  });

  it("needs a folder", async () => {
    expect(await main(["new-theme"], {}, root)).toBe(1);
  });
});

describe("zerocart build", () => {
  it("builds an offline export into --out and exits 0", async () => {
    const out = join(dir, "site");
    const code = await main(
      ["build", "--theme", fixture("theme"), "--out", out, "--public", join(dir, "none"), "--data", fixture("data/site.json")],
      {},
    );
    expect(code).toBe(0);
    expect(await readFile(join(out, "index.html"), "utf8")).toContain("<h2>Hola</h2>");
  });

  it("needs a source or an export file", async () => {
    expect(await main(["build", "--theme", fixture("theme"), "--out", join(dir, "site")], {})).toBe(1);
  });

  it("needs BUILD_TOKEN when building from a source", async () => {
    expect(await main(["build", "--source", "https://shop.example"], {})).toBe(1);
  });

  it("builds an empty catalog from a source with no export yet only with --allow-empty-source", async () => {
    const server = createServer((_req, res) => res.writeHead(404).end());
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const args = ["build", "--theme", fixture("theme"), "--out", join(dir, "site"), "--public", join(dir, "none"), "--source", url];
      expect(await main(args, { BUILD_TOKEN: "t" })).toBe(1);
      expect(await main([...args, "--allow-empty-source"], { BUILD_TOKEN: "t" })).toBe(0);
      expect(await readFile(join(dir, "site", "index.html"), "utf8")).toContain("<main>");
    } finally {
      server.close();
    }
  });

  it("rejects unknown commands", async () => {
    expect(await main(["deploy"], {})).toBe(1);
  });
});

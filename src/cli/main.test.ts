import { mkdtemp, readFile, rm } from "node:fs/promises";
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

  it("rejects unknown commands", async () => {
    expect(await main(["dev"], {})).toBe(1);
  });
});

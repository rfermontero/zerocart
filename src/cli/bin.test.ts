import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "../..");

// What a consumer gets from a git install: prepare must produce everything the bin and the admin need.
describe("prepare builds the package for a git install", () => {
  beforeAll(() => {
    for (const path of ["dist/cli", "dist/site/admin", "dist/site/_zc"]) rmSync(join(root, path), { recursive: true, force: true });
    execFileSync("npm", ["run", "prepare"], { cwd: root, stdio: "pipe" });
  }, 120_000);

  it("produces the admin, the client and an executable CLI bundle", () => {
    expect(existsSync(join(root, "dist/site/admin/index.html"))).toBe(true);
    expect(existsSync(join(root, "dist/site/_zc/zc.js"))).toBe(true);
    const bin = join(root, "dist/cli/zerocart.mjs");
    expect(existsSync(bin)).toBe(true);
    expect(statSync(bin).mode & 0o111).not.toBe(0);
  });

  it("points the bin at that bundle and runs it with node", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.bin.zerocart).toBe("dist/cli/zerocart.mjs");
    const run = spawnSync(process.execPath, [join(root, pkg.bin.zerocart), "build"], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("pass a source URL or an export file");
  });
});

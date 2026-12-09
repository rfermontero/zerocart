import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const store = join(import.meta.dirname, "../../examples/store");
const root = join(import.meta.dirname, "../..");

// JSONC: strip // comments and trailing commas, then parse.
const readJsonc = (path: string) => JSON.parse(readFileSync(path, "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1"));

describe("examples/store", () => {
  const config = readJsonc(join(store, "wrangler.jsonc"));

  it("points the worker, migrations and assets at the zerocart package and the build output", () => {
    expect(config.main).toBe("node_modules/zerocart/src/worker/index.ts");
    expect(config.d1_databases[0]).toMatchObject({ binding: "DB", migrations_dir: "node_modules/zerocart/migrations" });
    expect(existsSync(join(root, "migrations"))).toBe(true);
    expect(config.assets).toMatchObject({ directory: "./dist/site", binding: "ASSETS", not_found_handling: "404-page", run_worker_first: ["/api/*"] });
  });

  it("loads the same module rules as the framework, so the worker's .md imports bundle", () => {
    expect(config.rules).toEqual(readJsonc(join(root, "wrangler.jsonc")).rules);
  });

  it("declares the queue and email bindings the Worker uses", () => {
    expect(config.queues.producers).toEqual([{ binding: "ACTIONS", queue: "zerocart-actions" }]);
    expect(config.queues.consumers[0]).toMatchObject({ queue: "zerocart-actions" });
    expect(config.send_email).toEqual([{ name: "EMAIL" }]);
  });

  it("has a package.json whose build command is the Workers Builds command, without the first-deploy flag", () => {
    const pkg = readJsonc(join(store, "package.json"));
    expect(pkg.dependencies.zerocart).toBe("git+https://github.com/rfermontero/zerocart.git");
    expect(pkg.devDependencies.wrangler).toBeDefined();
    expect(pkg.scripts.build).toBe("zerocart build --theme ./theme --out dist/site --source $ZC_SOURCE_URL");
    expect(pkg.scripts.build).not.toContain("--allow-empty-source");
  });

  it("ignores local secrets, build output, local state and dependencies", () => {
    const ignored = readFileSync(join(store, ".gitignore"), "utf8").split("\n").map((line) => line.trim());
    for (const entry of [".dev.vars", "dist/", ".wrangler/", "node_modules/"]) expect(ignored).toContain(entry);
  });

  it("lists every secret the Worker reads in .dev.vars.example", () => {
    const vars = readFileSync(join(store, ".dev.vars.example"), "utf8");
    for (const key of ["ZC_SECRET_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "ADMIN_EMAILS", "BUILD_TOKEN"]) {
      expect(vars).toMatch(new RegExp(`^#?\\s*${key}=`, "m"));
    }
  });
});

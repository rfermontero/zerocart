import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { configDefaults, defineConfig } from "vitest/config";

const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));

// The static build runs in Node (esbuild, filesystem); everything else runs in workerd.
const nodeOnly = ["src/build/**", "src/cli/**"];

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.jsonc" },
            miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
          }),
        ],
        test: {
          name: "worker",
          include: ["src/**/*.test.ts"],
          exclude: [...configDefaults.exclude, ...nodeOnly],
          setupFiles: ["./test/setup.ts"],
        },
      },
      {
        test: {
          name: "node",
          environment: "node",
          include: nodeOnly.map((glob) => `${glob.replace("/**", "")}/**/*.test.ts`),
        },
      },
    ],
  },
});

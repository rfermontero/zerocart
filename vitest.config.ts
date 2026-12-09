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
            miniflare: {
              bindings: {
                TEST_MIGRATIONS: migrations,
                ZC_SECRET_KEY: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
                GOOGLE_CLIENT_ID: "test-client-id",
                GOOGLE_CLIENT_SECRET: "test-client-secret",
                ADMIN_EMAILS: " Owner@Example.com, second@example.com ",
              },
              r2Buckets: ["IMAGES"],
            },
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

import { copyFileSync, cpSync, mkdirSync } from "node:fs";
import { build } from "esbuild";

const out = "dist/site/admin";
mkdirSync(out, { recursive: true });
await build({
  entryPoints: ["admin/src/main.tsx"],
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  jsxImportSource: "preact",
  outfile: `${out}/app.js`,
});
copyFileSync("admin/index.html", `${out}/index.html`);
cpSync("public", "dist/site", { recursive: true });

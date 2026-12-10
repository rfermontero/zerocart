import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, extname, join, posix } from "node:path";
import { build } from "esbuild";

const ENTRY = /\.(js|ts|css)$/;
const hash8 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex").slice(0, 8);

// The name a copied file gets under assets/: its path with the content hash before the extension.
export const hashedName = (rel: string, bytes: Uint8Array): string => {
  const ext = extname(rel);
  return posix.join(posix.dirname(rel), `${basename(rel, ext)}.${hash8(bytes)}${ext}`);
};

// Maps each file in theme/assets (by path under assets/) to its hashed name under <out>/assets.
// Top-level .js/.ts/.css files are bundle entries; everything else is copied as-is.
export async function buildAssets(themeDir: string, outDir: string): Promise<Map<string, string>> {
  const manifest = new Map<string, string>();
  const assetsDir = join(themeDir, "assets");
  if (!existsSync(assetsDir)) return manifest;
  const outAssets = join(outDir, "assets");

  const entries = (await readdir(assetsDir, { withFileTypes: true }))
    .filter((e) => e.isFile() && ENTRY.test(e.name))
    .map((e) => e.name);
  if (entries.length) {
    const result = await build({
      absWorkingDir: themeDir,
      entryPoints: entries.map((e) => join("assets", e)),
      bundle: true,
      minify: true,
      format: "esm",
      target: "es2022",
      sourcemap: false,
      entryNames: "[name].[hash]",
      assetNames: "[name].[hash]",
      loader: { ".woff": "file", ".woff2": "file", ".png": "file", ".jpg": "file", ".webp": "file", ".svg": "file" },
      outdir: outAssets,
      metafile: true,
      write: true,
      logLevel: "silent",
    });
    for (const [output, info] of Object.entries(result.metafile.outputs)) {
      if (info.entryPoint) manifest.set(basename(info.entryPoint), basename(output));
    }
  }

  async function copy(relDir: string): Promise<void> {
    for (const entry of await readdir(join(assetsDir, relDir), { withFileTypes: true })) {
      const rel = posix.join(relDir, entry.name);
      if (entry.isDirectory()) {
        await copy(rel);
      } else if (!(relDir === "" && ENTRY.test(entry.name))) {
        const bytes = await readFile(join(assetsDir, rel));
        const hashed = hashedName(rel, bytes);
        await mkdir(join(outAssets, relDir), { recursive: true });
        await writeFile(join(outAssets, hashed), bytes);
        manifest.set(rel, hashed);
      }
    }
  }
  await copy("");
  return manifest;
}

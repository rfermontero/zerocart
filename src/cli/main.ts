import { existsSync } from "node:fs";
import { cp, readdir, stat } from "node:fs/promises";
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { buildSite } from "../build/site";
import { dev } from "./dev";
import { seed } from "./seed";

const USAGE = [
  "usage: zerocart build [--theme <dir>] [--out <dir>] [--public <dir>] [--allow-empty-source] (--source <url> | --data <file>)",
  "       zerocart new-theme <dir>",
  "       zerocart dev [--theme <dir>]",
  "       zerocart seed",
].join("\n");

export async function main(argv: string[], env: Record<string, string | undefined>, packageDir?: string): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        theme: { type: "string" },
        out: { type: "string" },
        public: { type: "string" },
        source: { type: "string" },
        data: { type: "string" },
        "allow-empty-source": { type: "boolean" },
      },
    });
  } catch (error) {
    console.error(`error: ${(error as Error).message}\n${USAGE}`);
    return 1;
  }
  const { positionals, values } = parsed;
  const [command, ...rest] = positionals;
  if (command === "new-theme" && rest.length === 1) return newTheme(rest[0], packageDir);
  if (command === "dev" && rest.length === 0) {
    return dev({ themeDir: resolve(values.theme ?? "theme"), env, build: (argv, buildEnv) => main(argv, buildEnv, packageDir) });
  }
  if (command === "seed" && rest.length === 0) return seed();
  if (command !== "build" || rest.length > 0) {
    console.error(USAGE);
    return 1;
  }

  const sourceUrl = values.source ?? env.ZC_SOURCE_URL;
  if (sourceUrl && values.data) {
    console.error("error: use either --source or --data, not both");
    return 1;
  }
  if (sourceUrl && !env.BUILD_TOKEN) {
    console.error("error: BUILD_TOKEN is required with --source");
    return 1;
  }

  try {
    const report = await buildSite({
      themeDir: resolve(values.theme ?? "theme"),
      outDir: resolve(values.out ?? "dist/site"),
      publicDir: resolve(values.public ?? "public"),
      source: sourceUrl ? { url: sourceUrl.replace(/\/$/, ""), token: env.BUILD_TOKEN! } : undefined,
      data: values.data,
      allowEmptySource: values["allow-empty-source"],
      packageDir,
    });
    for (const warning of report.warnings) console.warn(`warning: ${warning}`);
    console.log(`built ${report.pages} pages, ${report.assets} assets, ${report.media} media files`);
    return 0;
  } catch (error) {
    console.error(`error: ${(error as Error).message}`);
    return 1;
  }
}

// Copies the default theme; never writes into a folder that already has files.
async function newTheme(target: string, packageDir: string | undefined): Promise<number> {
  if (!packageDir) {
    console.error("error: new-theme needs the zerocart package");
    return 1;
  }
  const dest = resolve(target);
  if (existsSync(dest)) {
    if (!(await stat(dest)).isDirectory()) {
      console.error(`error: ${target} is a file; choose a folder`);
      return 1;
    }
    if ((await readdir(dest)).length > 0) {
      console.error(`error: ${target} is not empty; choose another folder`);
      return 1;
    }
  }
  await cp(join(packageDir, "themes", "default"), dest, { recursive: true });
  console.log(`created ${target} from the default theme: run zerocart dev --theme ${target}`);
  return 0;
}

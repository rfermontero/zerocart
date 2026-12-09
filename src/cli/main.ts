import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildSite } from "../build/site";

const USAGE = "usage: zerocart build [--theme <dir>] [--out <dir>] [--public <dir>] [--allow-empty-source] (--source <url> | --data <file>)";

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
  if (positionals[0] !== "build" || positionals.length > 1) {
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

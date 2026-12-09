import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Liquid, Value } from "liquidjs";
import { renderMarkdown } from "../shared/markdown";
import type { ImageFile } from "./data";

export interface EngineOptions {
  themeDir: string;
  assets: Map<string, string>;
  currency: string;
}

// Resized files, smallest first; the original is only used when there is nothing else.
function sizes(image: { files: ImageFile[] }): ImageFile[] {
  const resized = image.files.filter((f) => f.kind !== "original").sort((a, b) => a.width - b.width);
  return resized.length ? resized : image.files;
}

export function createEngine({ themeDir, assets, currency }: EngineOptions): Liquid {
  const engine = new Liquid({ root: themeDir, extname: ".liquid", outputEscape: "escape", strictFilters: true });
  // shortcut: prices are formatted with es-ES only; a locale setting comes with the second market
  const money = new Intl.NumberFormat("es-ES", { style: "currency", currency });

  engine.registerFilter("money", (cents: number | null) => (cents === null ? "" : money.format(cents / 100)));
  engine.registerFilter("asset_url", (name: string) => {
    const file = assets.get(name);
    if (!file) throw new Error(`asset not found: ${name}`);
    return `/assets/${file}`;
  });
  engine.registerFilter("image_url", (image: { files: ImageFile[] }, width?: number) => {
    const files = sizes(image);
    return (files.find((f) => f.width >= (width ?? Infinity)) ?? files.at(-1))?.url ?? "";
  });
  // For JSON-LD and other data blocks: < > & and the line separators become \u escapes, so no value can close the script.
  engine.registerFilter("json_script", {
    raw: true,
    handler: (value: unknown) =>
      (JSON.stringify(value) ?? "null").replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`),
  });
  // The renderer escapes its input, so its output is not escaped again.
  engine.registerFilter("markdown", { raw: true, handler: (md: string) => renderMarkdown(md ?? "") });
  engine.registerFilter("image_srcset", (image: { files: ImageFile[] }) =>
    sizes(image).map((f) => `${f.url} ${f.width}w`).join(", "),
  );

  engine.registerTag("section", {
    parse(token) {
      this.value = new Value(token.args, this.liquid);
    },
    *render(ctx, emitter): Generator<unknown, void, string> {
      const name = yield this.value.value(ctx, false);
      emitter.write(yield engine.renderFile(`sections/${name}`, ctx.getAll()));
    },
  });

  engine.registerTag("svg", {
    parse(token) {
      const match = /^(['"])([a-z0-9_-]+)\1$/i.exec(token.args.trim());
      if (!match) throw new Error(`svg tag takes a quoted name, got ${token.args}`);
      this.name = match[2];
    },
    *render(_ctx, emitter): Generator<unknown, void, string> {
      emitter.write(readFileSync(join(themeDir, "assets", "svg", `${this.name}.svg`), "utf8"));
    },
  });

  return engine;
}

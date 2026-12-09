import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

// The store repo's own wrangler first, then the one zerocart depends on.
export function wranglerBin(): string {
  for (const from of [join(process.cwd(), "package.json"), import.meta.url]) {
    try {
      return join(createRequire(from).resolve("wrangler/package.json"), "..", "bin", "wrangler.js");
    } catch {
      // not installed there
    }
  }
  throw new Error("wrangler is not installed: add it as a dev dependency of your store repo");
}

export function runWrangler(args: string[], stdio: "inherit" | "pipe" = "inherit"): Promise<number> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [wranglerBin(), ...args], { stdio });
    child.once("error", fail);
    child.once("exit", (code) => done(code ?? 1));
  });
}

export async function queryLocal<T>(sql: string): Promise<T[]> {
  const out: string[] = [];
  const code = await new Promise<number>((done, fail) => {
    const child = spawn(process.execPath, [wranglerBin(), "d1", "execute", "DB", "--local", "--json", "--command", sql], { stdio: ["ignore", "pipe", "inherit"] });
    child.stdout.on("data", (chunk) => out.push(String(chunk)));
    child.once("error", fail);
    child.once("exit", (c) => done(c ?? 1));
  });
  if (code !== 0) throw new Error(`wrangler d1 execute failed (${code})`);
  const [result] = JSON.parse(out.join("")) as { results: T[] }[];
  return result.results;
}

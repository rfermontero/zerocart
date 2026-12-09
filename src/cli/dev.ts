import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, watch } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { runWrangler, wranglerBin } from "./wrangler";


// Keeps an existing BUILD_TOKEN, fills an empty one, appends one otherwise: the build and wrangler dev read the same value.
export function ensureDevToken(content: string): { content: string; token: string } {
  const lines = content.split("\n");
  const index = lines.findIndex((line) => line.startsWith("BUILD_TOKEN="));
  const current = index === -1 ? "" : lines[index].slice("BUILD_TOKEN=".length);
  if (current) return { content, token: current };
  const token = randomBytes(32).toString("base64");
  if (index !== -1) {
    lines[index] = `BUILD_TOKEN=${token}`;
    return { content: lines.join("\n"), token };
  }
  const body = content.replace(/\n*$/, "");
  return { content: (body ? `${body}\n` : "") + `BUILD_TOKEN=${token}\n`, token };
}

// Only a child that is still running counts: a port answered by some other process must not pass for ours.
export async function waitForWorker(child: { exitCode: number | null }, url: string, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until && child.exitCode === null) {
    if (await fetch(`${url}/api/health`).then((r) => r.ok, () => false)) return true;
    await new Promise((done) => setTimeout(done, 500));
  }
  return false;
}

// wrangler dev takes a port we just checked is free, so the answer we poll is the one we started.
export function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(port));
    });
  });
}

// Starts wrangler dev on the store and rebuilds dist/site whenever the theme changes.
// wrangler dev serves dist/site from disk; if a browser shows stale files, reload, and restart dev if wrangler does not pick them up.
export async function dev(opts: { themeDir: string; build: (argv: string[], env: Record<string, string | undefined>) => Promise<number>; env: Record<string, string | undefined> }): Promise<number> {
  if (!existsSync(join(opts.themeDir, "theme.json"))) {
    console.error(`error: ${opts.themeDir} is not a theme (theme.json missing): run zerocart new-theme ${opts.themeDir}`);
    return 1;
  }
  const { content, token } = ensureDevToken(existsSync(".dev.vars") ? readFileSync(".dev.vars", "utf8") : "");
  writeFileSync(".dev.vars", content);
  await mkdir("dist/site", { recursive: true });
  if ((await runWrangler(["d1", "migrations", "apply", "DB", "--local"])) !== 0) return 1;

  const port = await freePort();
  const url = `http://localhost:${port}`;
  const child = spawn(process.execPath, [wranglerBin(), "dev", "--port", String(port)], { stdio: "inherit" });
  const stop = () => child.kill("SIGINT");
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (!(await waitForWorker(child, url, 90_000))) {
    child.kill("SIGINT");
    console.error(`error: wrangler dev did not start on ${url}`);
    return 1;
  }

  const env = { ...opts.env, BUILD_TOKEN: token };
  const rebuild = () => opts.build(["build", "--theme", opts.themeDir, "--out", "dist/site", "--source", url], env);
  let queued = false;
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    if (running) return void (queued = true);
    running = rebuild().then((code) => console.log(code === 0 ? "rebuilt" : "rebuild failed"), (e) => console.error(e)).finally(() => {
      running = undefined;
      if (queued) {
        queued = false;
        run();
      }
    });
  };
  await rebuild();
  const watcher = watch(opts.themeDir, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(run, 200);
  });

  const code = await new Promise<number>((done) => child.once("exit", (c) => done(c ?? 0)));
  watcher.close();
  return code;
}

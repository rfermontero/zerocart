import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSite } from "./site";

const themeDir = join(import.meta.dirname, "../../test/fixtures/theme");
let dir: string;
let server: Server | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "zc-empty-"));
});

afterEach(async () => {
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

// A store that has not been deployed yet answers 404 (or nothing at all) to the build's requests.
async function sourceAnswering(status: number, body = ""): Promise<string> {
  server = createServer((_req, res) => {
    res.writeHead(status, { "content-type": body ? "application/json" : "text/plain" }).end(body);
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

const build = (source: { url: string; token: string }, allowEmptySource?: boolean) =>
  buildSite({ themeDir, outDir: join(dir, "site"), publicDir: join(dir, "none"), source, allowEmptySource });

describe("buildSite with --allow-empty-source", () => {
  it("builds an empty catalog with a warning when the store answers 404", async () => {
    const url = await sourceAnswering(404);
    const report = await build({ url, token: "t" }, true);
    expect(report.pages).toBeGreaterThan(0);
    expect(report.warnings.some((w) => w.includes("empty catalog"))).toBe(true);
  });

  it("builds an empty catalog with a warning when the store is unreachable", async () => {
    const closed = await sourceAnswering(200);
    await new Promise<void>((done) => server!.close(() => done()));
    server = undefined;
    const report = await build({ url: closed, token: "t" }, true);
    expect(report.pages).toBeGreaterThan(0);
    expect(report.warnings.some((w) => w.includes("empty catalog"))).toBe(true);
  });

  it("still fails without the flag", async () => {
    const url = await sourceAnswering(404);
    await expect(build({ url, token: "t" })).rejects.toThrow("failed: 404");
  });

  it("still fails on a 404 that is a Zerocart JSON error, even with the flag", async () => {
    const url = await sourceAnswering(404, JSON.stringify({ error: "not_found" }));
    await expect(build({ url, token: "t" }, true)).rejects.toThrow("failed: 404");
  });

  it("still fails when the worker has no BUILD_TOKEN (503 build_token_missing), even with the flag", async () => {
    const url = await sourceAnswering(503, JSON.stringify({ error: "build_token_missing" }));
    await expect(build({ url, token: "t" }, true)).rejects.toThrow("failed: 503");
  });

  it("still fails on a wrong token, even with the flag", async () => {
    const url = await sourceAnswering(401);
    await expect(build({ url, token: "t" }, true)).rejects.toThrow("failed: 401");
  });
});

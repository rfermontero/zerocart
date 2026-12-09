import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { ensureDevToken, freePort, waitForWorker } from "./dev";

describe("ensureDevToken", () => {
  it("adds a BUILD_TOKEN to a .dev.vars that has none and keeps the other lines", () => {
    const { content, token } = ensureDevToken("ZC_SECRET_KEY=abc\n");
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(content).toBe(`ZC_SECRET_KEY=abc\nBUILD_TOKEN=${token}\n`);
  });

  it("creates the file when there is none", () => {
    const { content, token } = ensureDevToken("");
    expect(content).toBe(`BUILD_TOKEN=${token}\n`);
  });

  it("keeps an existing token", () => {
    expect(ensureDevToken("BUILD_TOKEN=secret-1\nX=1\n")).toEqual({ content: "BUILD_TOKEN=secret-1\nX=1\n", token: "secret-1" });
  });

  it("fills an empty BUILD_TOKEN in place", () => {
    const { content, token } = ensureDevToken("BUILD_TOKEN=\nX=1\n");
    expect(token).not.toBe("");
    expect(content).toBe(`BUILD_TOKEN=${token}\nX=1\n`);
  });
});

describe("waitForWorker", () => {
  it("is not satisfied by a server that answers while our child has exited", async () => {
    const server = createServer((_req, res) => res.end('{"ok":true}'));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      expect(await waitForWorker({ exitCode: 1 }, url, 2_000)).toBe(false);
      expect(await waitForWorker({ exitCode: null }, url, 2_000)).toBe(true);
    } finally {
      server.close();
    }
  });
});

describe("freePort", () => {
  it("returns a port nothing listens on yet", async () => {
    const port = await freePort();
    const server = createServer();
    await new Promise<void>((done, fail) => {
      server.once("error", fail);
      server.listen(port, "127.0.0.1", done);
    });
    server.close();
  });
});

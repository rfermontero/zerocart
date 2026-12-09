import { describe, expect, it } from "vitest";
import { ensureDevToken } from "./dev";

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

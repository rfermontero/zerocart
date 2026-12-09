import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown";

describe("renderMarkdown", () => {
  it("renders paragraphs and line breaks", () => {
    expect(renderMarkdown("one\ntwo\n\nthree")).toBe("<p>one<br>two</p><p>three</p>");
  });

  it("renders headings one to three levels deep", () => {
    expect(renderMarkdown("# A\n## B\n### C\n#### D")).toBe("<h1>A</h1><h2>B</h2><h3>C</h3><p>#### D</p>");
  });

  it("renders bold and italic", () => {
    expect(renderMarkdown("**bold** and *soft*")).toBe("<p><strong>bold</strong> and <em>soft</em></p>");
  });

  it("renders unordered and ordered lists", () => {
    expect(renderMarkdown("- a\n- b\n\n1. c\n2. d")).toBe("<ul><li>a</li><li>b</li></ul><ol><li>c</li><li>d</li></ol>");
  });

  it("renders a horizontal rule", () => {
    expect(renderMarkdown("a\n\n---\n\nb")).toBe("<p>a</p><hr><p>b</p>");
  });

  it("renders http, https, mailto and single-slash links", () => {
    expect(renderMarkdown("[a](https://x.test/?b=1&c=2)")).toBe('<p><a href="https://x.test/?b=1&amp;c=2" rel="noopener noreferrer">a</a></p>');
    expect(renderMarkdown("[m](mailto:info@x.test)")).toBe('<p><a href="mailto:info@x.test" rel="noopener noreferrer">m</a></p>');
    expect(renderMarkdown("[r](/aviso-legal)")).toBe('<p><a href="/aviso-legal" rel="noopener noreferrer">r</a></p>');
  });

  it("escapes raw HTML instead of rendering it", () => {
    const html = renderMarkdown("<script>alert(1)</script> <img src=x onerror=alert(1)>");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
  });

  it.each([
    ["javascript scheme", "[x](javascript:alert(1))"],
    ["mixed-case javascript scheme", "[x](JaVaScRiPt:alert(1))"],
    ["entity-encoded scheme", "[x](&#106;avascript:alert(1))"],
    ["tab inside scheme", "[x](java\tscript:alert(1))"],
    ["data URL", "[x](data:text/html,<script>alert(1)</script>)"],
    ["vbscript", "[x](vbscript:msgbox(1))"],
    ["protocol-relative", "[x](//evil.test/a)"],
    ["backslash host", "[x](/\\evil.test)"],
  ])("does not turn a %s into a link", (_, md) => {
    const html = renderMarkdown(md);
    expect(html).not.toContain("<a ");
    expect(html).not.toMatch(/href/i);
  });

  it("cannot break out of a link attribute", () => {
    const html = renderMarkdown('[x](https://a.test/"onmouseover="alert(1))');
    expect(html).not.toContain('"onmouseover');
    expect(html).not.toContain('"onmouseover="');
  });

  it("keeps markup inside link text escaped", () => {
    const html = renderMarkdown("[<img src=x onerror=alert(1)>](https://a.test)");
    expect(html).not.toContain("<img");
  });

  it("substitutes known variables, escaped, and leaves unknown ones", () => {
    expect(renderMarkdown("Ref {{ order.number }} {{ order.secret }}", { "order.number": "<b>1</b>" })).toBe(
      "<p>Ref &lt;b&gt;1&lt;/b&gt; {{ order.secret }}</p>",
    );
  });

  it("returns an empty string for empty input", () => {
    expect(renderMarkdown("")).toBe("");
    expect(renderMarkdown("  \n\n ")).toBe("");
  });

  it("keeps a link inside bold without splitting the tags", () => {
    expect(renderMarkdown("**[a](https://x.test)**")).toBe('<p><strong><a href="https://x.test" rel="noopener noreferrer">a</a></strong></p>');
  });

  it("does not let bold run into a link's label", () => {
    expect(renderMarkdown("**a [b** c](https://x.test)")).toBe('<p>**a <a href="https://x.test" rel="noopener noreferrer">b** c</a></p>');
  });

  it("does not turn a label longer than 200 characters into a link", () => {
    const html = renderMarkdown(`[${"x".repeat(300)}](https://x.test)`);
    expect(html).not.toContain("<a ");
  });

  // Machine-independent: a linear renderer takes about 4x as long for 4x the input, a quadratic one about 16x.
  const PATHOLOGICAL = [
    ["an unclosed bracket run", "["],
    ["an unclosed link start run", "[a]("],
    ["a link without its closing paren, repeated", "[a](b"],
    ["an unclosed bold run", "**"],
    ["an unclosed italic run", "*"],
  ] as const;
  const cost = (unit: string, repeats: number) => {
    const md = unit.repeat(repeats);
    let best = Infinity;
    for (let run = 0; run < 3; run++) {
      const start = performance.now();
      renderMarkdown(md);
      best = Math.min(best, performance.now() - start);
    }
    return best;
  };

  it.each(PATHOLOGICAL)("scales linearly on %s", (_, unit) => {
    renderMarkdown(unit.repeat(2500));
    const small = Math.max(cost(unit, 2500), 1);
    const large = cost(unit, 10000);
    expect(large).toBeLessThan(small * 8);
    expect(large).toBeLessThan(200);
  });
});

import { describe, expect, it } from "vitest";
import { renderInstructions } from "./manual";

const vars = { number: "Z-000007", total: "12.00 EUR" };

describe("renderInstructions", () => {
  it("escapes raw HTML instead of rendering it", () => {
    const html = renderInstructions("<script>alert(1)</script> <img src=x onerror=alert(1)>", vars);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
  });

  it("renders paragraphs, line breaks and bold", () => {
    expect(renderInstructions("Pay **twice**\nthen wait\n\nThanks", vars)).toBe(
      "<p>Pay <strong>twice</strong><br>then wait</p><p>Thanks</p>",
    );
  });

  it("renders only http and https links, with safe attributes", () => {
    const ok = renderInstructions("[bank](https://example.com/a?b=1&c=2)", vars);
    expect(ok).toBe('<p><a href="https://example.com/a?b=1&amp;c=2" rel="noopener noreferrer">bank</a></p>');
    expect(renderInstructions("[x](javascript:alert(1))", vars)).toBe("<p>[x](javascript:alert(1))</p>");
  });

  it("cannot break out of a link attribute", () => {
    const html = renderInstructions('[x](https://a.test/"onmouseover="alert(1))', vars);
    expect(html).not.toContain('"onmouseover');
  });

  it("substitutes order variables, escaped", () => {
    const html = renderInstructions("Ref {{ order.number }} pay {{order.total}} {{ order.secret }}", {
      number: "<b>1</b>",
      total: "1 EUR",
    });
    expect(html).toBe("<p>Ref &lt;b&gt;1&lt;/b&gt; pay 1 EUR {{ order.secret }}</p>");
  });

  it("returns an empty string for empty instructions", () => {
    expect(renderInstructions("", vars)).toBe("");
  });
});

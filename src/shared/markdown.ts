// Shared by the Worker (manual payment instructions) and the Node build (the markdown Liquid filter).
const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

// Checked after escaping, so no quote can end the href attribute. Protocol-relative and backslash targets are refused.
const SAFE_HREF = /^(https?:\/\/|mailto:|\/(?![/\\]))[^\s"'<>]*$/i;

// Bounded quantifiers keep every match linear: an unclosed run of brackets or markers cannot make the renderer quadratic.
const LINK = /\[([^\][\n]{1,200})\]\(([^\s)*]{1,500})\)/g;

// Links are swapped for tokens before emphasis runs, so an emphasis marker never opens inside a link or closes outside it.
function inline(line: string, vars: Record<string, string>): string {
  const links: string[] = [];
  const html = escapeHtml(line.replace(/\0/g, ""))
    .replace(LINK, (match, label: string, url: string) => {
      if (!SAFE_HREF.test(url)) return match;
      links.push(`<a href="${url}" rel="noopener noreferrer">${label}</a>`);
      return `\0${links.length - 1}\0`;
    })
    .replace(/\*\*(.{1,500}?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.{1,500}?)\*/g, "<em>$1</em>")
    .replace(/\0(\d+)\0/g, (_, i: string) => links[Number(i)]);
  return html.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, key: string) => (key in vars ? escapeHtml(vars[key]) : match));
}

// Escape first, then only the markup below: headings #..###, paragraphs, lists, rules, bold, italic and safe links.
// Variables ({{ key }}) are substituted after escaping, so a value can never add markup.
export function renderMarkdown(md: string, vars: Record<string, string> = {}): string {
  const out: string[] = [];
  let para: string[] = [];
  let list: "ul" | "ol" | null = null;
  let items: string[] = [];
  const closePara = () => {
    if (para.length) out.push(`<p>${para.join("<br>")}</p>`);
    para = [];
  };
  const closeList = () => {
    if (list) out.push(`<${list}>${items.join("")}</${list}>`);
    list = null;
    items = [];
  };
  for (const line of md.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trim())) {
    const bullet = /^- (.*)$|^\* (.*)$/.exec(line);
    const ordered = /^\d+\. (.*)$/.exec(line);
    const heading = /^(#{1,3}) (.*)$/.exec(line);
    if (bullet || ordered) {
      closePara();
      const tag = bullet ? "ul" : "ol";
      if (list !== tag) closeList();
      list = tag;
      items.push(`<li>${inline((bullet?.[1] ?? bullet?.[2] ?? ordered?.[1])!, vars)}</li>`);
      continue;
    }
    closeList();
    if (!line) closePara();
    else if (heading) {
      closePara();
      out.push(`<h${heading[1].length}>${inline(heading[2], vars)}</h${heading[1].length}>`);
    } else if (line === "---" || line === "***") {
      closePara();
      out.push("<hr>");
    } else para.push(inline(line, vars));
  }
  closePara();
  closeList();
  return out.join("");
}

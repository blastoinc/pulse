// Shared with the inline script. Keep this function free of module bindings.
export function renderMarkdown(source: unknown): string {
  const escape = (value: unknown) =>
    String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  const decode = (value: string) =>
    value
      .replaceAll("&quot;", '"')
      .replaceAll("&#39;", "'")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&");
  const safeHref = (href: string) => {
    const raw = decode(href).trim();
    if (!/^(https?:\/\/|mailto:)/i.test(raw)) return "";
    if (/[\u0000-\u001F\u007F\s<>"'\\]/.test(raw)) return "";
    return raw;
  };
  const slots: string[] = [];
  const hold = (html: string) => {
    const token = "\u0000" + slots.length + "\u0000";
    slots.push(html);
    return token;
  };
  const restore = (html: string) =>
    html.replace(/\u0000(\d+)\u0000/g, (_, index) => slots[Number(index)] ?? "");
  const link = (label: string, href: string, original: string) => {
    const safe = safeHref(href);
    if (!safe) return original;
    return hold(
      '<a href="' +
        escape(safe) +
        '" target="_blank" rel="noopener noreferrer">' +
        label +
        "</a>",
    );
  };
  const inline = (text: string): string => {
    let out = text.replace(/`([^`\n]+)`/g, (_, code) => hold("<code>" + code + "</code>"));
    out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (match, alt, href) => link(alt || href, href, match));
    out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label, href) => link(inline(label), href, match));
    out = out.replace(/&lt;((?:https?:\/\/|mailto:)[^&\s]+(?:&amp;[^&\s]+)*)&gt;/gi, (match, href) =>
      link(href, href, match),
    );
    out = out.replace(/(^|[\s>])((?:https?:\/\/|mailto:)[^\s<]+)/gi, (_, lead, href) => {
      const decoded = decode(href);
      const trimmed = decoded.replace(/[),.;:!?]+$/, "");
      const trail = decoded.slice(trimmed.length);
      return lead + link(escape(trimmed), escape(trimmed), escape(trimmed)) + escape(trail);
    });
    out = out.replace(/~~([^~\n]+?)~~/g, "<del>$1</del>");
    out = out.replace(/\*\*\*([^*\n]+?)\*\*\*/g, "<strong><em>$1</em></strong>");
    out = out.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/\*([^*\n]+?)\*/g, "<em>$1</em>");
    out = out.replace(/(^|[^A-Za-z0-9])___([^_\n]+?)___(?![A-Za-z0-9])/g, "$1<strong><em>$2</em></strong>");
    out = out.replace(/(^|[^A-Za-z0-9])__([^_\n]+?)__(?![A-Za-z0-9])/g, "$1<strong>$2</strong>");
    out = out.replace(/(^|[^A-Za-z0-9])_([^_\n]+?)_(?![A-Za-z0-9])/g, "$1<em>$2</em>");
    return out;
  };
  const splitRow = (line: string) => {
    let row = line.trim();
    if (row.startsWith("|")) row = row.slice(1);
    if (row.endsWith("|")) row = row.slice(0, -1);
    return row.split("|").map((cell) => cell.trim());
  };
  const isDivider = (line: string) =>
    /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
  const alignOf = (cell: string) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    return left && right ? "center" : right ? "right" : left ? "left" : "";
  };
  const isBlockStart = (line: string, next = "") =>
    /^```/.test(line) ||
    /^#{1,6}\s+\S/.test(line) ||
    /^(?:\*\s*){3,}$|^(?:-\s*){3,}$|^(?:_\s*){3,}$/.test(line.trim()) ||
    /^&gt;\s?/.test(line) ||
    /^\s*[-*+]\s+\S/.test(line) ||
    /^\s*\d+\.\s+\S/.test(line) ||
    (line.includes("|") && isDivider(next));
  const renderBlocks = (lines: string[]): string => {
    const html: string[] = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i += 1;
        continue;
      }
      const fence = line.match(/^```([^`]*)$/);
      if (fence) {
        const body: string[] = [];
        i += 1;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) {
          body.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        html.push("<pre><code>" + body.join("\n") + "</code></pre>");
        continue;
      }
      const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
      if (heading) {
        const level = heading[1].length;
        html.push("<h" + level + ">" + inline(heading[2]) + "</h" + level + ">");
        i += 1;
        continue;
      }
      if (/^(?:\*\s*){3,}$|^(?:-\s*){3,}$|^(?:_\s*){3,}$/.test(line.trim())) {
        html.push("<hr>");
        i += 1;
        continue;
      }
      if (/^&gt;\s?/.test(line)) {
        const quote: string[] = [];
        while (i < lines.length && /^&gt;\s?/.test(lines[i])) {
          quote.push(lines[i].replace(/^&gt;\s?/, ""));
          i += 1;
        }
        html.push("<blockquote>" + renderBlocks(quote) + "</blockquote>");
        continue;
      }
      if (line.includes("|") && isDivider(lines[i + 1] ?? "")) {
        const heads = splitRow(line);
        const aligns = splitRow(lines[i + 1]).map(alignOf);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
          rows.push(splitRow(lines[i]));
          i += 1;
        }
        const cell = (tag: string, value: string, align: string) =>
          "<" + tag + (align ? ' style="text-align:' + align + '"' : "") + ">" + inline(value) + "</" + tag + ">";
        html.push(
          "<table><thead><tr>" +
            heads.map((value, index) => cell("th", value, aligns[index] ?? "")).join("") +
            "</tr></thead><tbody>" +
            rows
              .map(
                (row) =>
                  "<tr>" +
                  heads.map((_, index) => cell("td", row[index] ?? "", aligns[index] ?? "")).join("") +
                  "</tr>",
              )
              .join("") +
            "</tbody></table>",
        );
        continue;
      }
      const unordered = line.match(/^(\s*)[-*+]\s+(.*)$/);
      const ordered = line.match(/^(\s*)\d+\.\s+(.*)$/);
      if (unordered || ordered) {
        const tag = unordered ? "ul" : "ol";
        const items: string[] = [];
        while (i < lines.length) {
          const item = lines[i].match(unordered ? /^(\s*)[-*+]\s+(.*)$/ : /^(\s*)\d+\.\s+(.*)$/);
          if (!item) break;
          const indent = item[1].length;
          const parts = [item[2]];
          i += 1;
          while (i < lines.length) {
            const nested = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
            if (nested && nested[1].length > indent) break;
            if (!lines[i].trim() || isBlockStart(lines[i], lines[i + 1] ?? "")) break;
            if (/^\s+/.test(lines[i])) {
              parts.push(lines[i].trim());
              i += 1;
              continue;
            }
            break;
          }
          let itemHtml = inline(parts.join(" "));
          if (i < lines.length) {
            const nested = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+/);
            if (nested && nested[1].length > indent) {
              const nestedLines: string[] = [];
              while (i < lines.length) {
                const next = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+/);
                if (next && next[1].length > indent) {
                  nestedLines.push(lines[i]);
                  i += 1;
                  continue;
                }
                if (/^\s+/.test(lines[i]) && lines[i].trim()) {
                  nestedLines.push(lines[i]);
                  i += 1;
                  continue;
                }
                break;
              }
              itemHtml += renderBlocks(nestedLines.map((entry) => entry.replace(/^\s{1,4}/, "")));
            }
          }
          items.push("<li>" + itemHtml + "</li>");
        }
        html.push("<" + tag + ">" + items.join("") + "</" + tag + ">");
        continue;
      }
      const para: string[] = [];
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i], lines[i + 1] ?? "")) {
        para.push(lines[i]);
        i += 1;
      }
      html.push("<p>" + para.map((entry) => inline(entry)).join("<br>") + "</p>");
    }
    return html.join("");
  };
  const text = String(source ?? "")
    .replaceAll("\u0000", "")
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n");
  return restore(renderBlocks(escape(text).split("\n")));
}

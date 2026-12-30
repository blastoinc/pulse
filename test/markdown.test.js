import test from "node:test";
import assert from "node:assert/strict";
import { KV, runPage } from "./adapter.js";

const { renderMarkdown } = await import("../src/ui.markdown.ts");
const { PulseApp } = await import("../src/app.ts");
const { pageFiles } = await import("../src/ui.ts");

const owner = { email: "owner@example.org", password: "correct horse" };

test("renderMarkdown formats the supported Markdown features", () => {
  const html = renderMarkdown([
    "# Title",
    "",
    "A **bold** and *italic* and ~~gone~~ word with `code`.",
    "",
    "- one",
    "- two",
    "",
    "1. first",
    "2. second",
    "",
    "> quoted",
    "",
    "```",
    "const x = 1;",
    "```",
    "",
    "See [Pulse](https://pulse.blasto.dev) and <https://blasto.dev> and mailto:help@example.org.",
    "",
    "| Name | Score |",
    "| --- | ---: |",
    "| Pulse | 9 |",
  ].join("\n"));
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<del>gone<\/del>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(html, /<ol><li>first<\/li><li>second<\/li><\/ol>/);
  assert.match(html, /<blockquote><p>quoted<\/p><\/blockquote>/);
  assert.match(html, /<pre><code>const x = 1;<\/code><\/pre>/);
  assert.match(html, /<a href="https:\/\/pulse\.blasto\.dev" target="_blank" rel="noopener noreferrer">Pulse<\/a>/);
  assert.match(html, /<a href="https:\/\/blasto\.dev" target="_blank" rel="noopener noreferrer">https:\/\/blasto\.dev<\/a>/);
  assert.match(html, /<a href="mailto:help@example.org" target="_blank" rel="noopener noreferrer">mailto:help@example.org<\/a>/);
  assert.match(html, /<table><thead><tr><th>Name<\/th><th style="text-align:right">Score<\/th><\/tr><\/thead>/);
  assert.match(html, /<td>Pulse<\/td><td style="text-align:right">9<\/td>/);
});

test("renderMarkdown escapes raw HTML and rejects unsafe links", () => {
  const html = renderMarkdown([
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    "[click](javascript:alert(1))",
    "[mail](mailto:help@example.org)",
    "[ok](https://example.org)",
    "[bad](https://example.org\" onclick=\"alert(1))",
    "![x](javascript:alert(1))",
    "`<b>code</b>`",
    "```\n<iframe src=javascript:alert(1)>\n```",
    "| <svg onload=alert(1)> | x |\n| --- | --- |\n| [x](data:text/html,hi) | y |",
  ].join("\n\n"));
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<img/i);
  assert.doesNotMatch(html, /<iframe/i);
  assert.doesNotMatch(html, /<svg/i);
  assert.doesNotMatch(html, /href="javascript:/i);
  assert.doesNotMatch(html, /href="data:/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /\[click\]\(javascript:alert\(1\)\)/);
  assert.match(html, /<a href="mailto:help@example.org"/);
  assert.match(html, /<a href="https:\/\/example.org"/);
  assert.match(html, /<code>&lt;b&gt;code&lt;\/b&gt;<\/code>/);
  assert.match(html, /<pre><code>&lt;iframe src=javascript:alert\(1\)&gt;<\/code><\/pre>/);
  assert.match(html, /<table>[\s\S]*&lt;svg onload=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /href="https:\/\/example.org&/);
  assert.match(html, /\[x\]\(data:text\/html,hi\)/);
});

test("renderMarkdown finishes on any fence length", () => {
  assert.equal(renderMarkdown("````js\n```\ninner\n```\n````\nafter"), "<pre><code>```\ninner\n```</code></pre><p>after</p>");
  assert.equal(renderMarkdown("```\nnever closed"), "<pre><code>never closed</code></pre>");
  for (const line of ["```a`b", "````a`b", "#", "|", "- ", "1. ", "> ", "***", "```"]) {
    assert.equal(typeof renderMarkdown(line + "\ntext\n" + line), "string");
  }
});

test("renderMarkdown keeps link names and addresses whole", () => {
  const anchor = (href, label) => '<a href="' + href + '" target="_blank" rel="noopener noreferrer">' + label + "</a>";
  assert.equal(renderMarkdown("[`Pulse`](https://example.org)"), "<p>" + anchor("https://example.org", "<code>Pulse</code>") + "</p>");
  assert.equal(renderMarkdown("[https://a.example](https://b.example)"), "<p>" + anchor("https://b.example", "https://a.example") + "</p>");
  const wiki = "https://example.org/wiki/Pulse_(signal_processing)";
  assert.equal(renderMarkdown("[reference](" + wiki + ")."), "<p>" + anchor(wiki, "reference") + ".</p>");
  assert.equal(renderMarkdown("(see " + wiki + ")."), "<p>(see " + anchor(wiki, wiki) + ").</p>");
});

test("renderMarkdown keeps escaped pipes and list levels", () => {
  const table = renderMarkdown("| Name | State |\n| --- | --- |\n| A \\| B | Available |\n| `x \\| y` | z \\|");
  assert.match(table, /<td>A \| B<\/td><td>Available<\/td>/);
  assert.match(table, /<td><code>x \| y<\/code><\/td><td>z \|<\/td>/);
  assert.equal(renderMarkdown("- Parent\n  - Child\n    - Grandchild\n  - Sibling\n- Next"),
    "<ul><li>Parent<ul><li>Child<ul><li>Grandchild</li></ul></li><li>Sibling</li></ul></li><li>Next</li></ul>");
});

test("Help chat renders assistant Markdown and keeps user messages plain", async () => {
  const db = new KV();
  const app = new PulseApp(db, { BLASTO_SETUP_CODE: "TEST", BLASTO_INVITE_CODES: "TEST" });
  const setup = await app.fetch(new Request("https://pulse.blasto.dev/api/auth/setup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...owner, invite_code: "TEST" }),
  }));
  const token = (await setup.json()).token;
  const me = await (await app.fetch(new Request("https://pulse.blasto.dev/api/auth/me", {
    headers: { Authorization: "Bearer " + token },
  }))).json();
  const html = await (await app.fetch(new Request("https://pulse.blasto.dev/"))).text();
  assert.match(pageFiles["app.js"], /function renderMarkdown/);
  assert.match(pageFiles["app.js"], /markdown\(m\.content\)/);
  assert.match(pageFiles["app.js"], /m\.role === "user" \? esc\(m\.content\)/);
  const chat = [
    { role: "user", content: "**keep stars** <script>alert(1)</script>" },
    {
      role: "assistant",
      content: [
        "## Answer",
        "",
        "Use **Export Markdown** and [docs](https://pulse.blasto.dev).",
        "",
        "<img src=x onerror=alert(1)>",
        "",
        "[xss](javascript:alert(1))",
      ].join("\n"),
    },
  ];
  const elements = {};
  const querySelector = (key) => (elements[key] ??= { value: "" });
  const sessionStorage = {
    getItem(key) { return this[key] ?? null; },
    setItem(key, value) { this[key] = value; },
    removeItem(key) { delete this[key]; },
  };
  sessionStorage.setItem("pulse.help." + me.user.id + ".en", JSON.stringify(chat));
  const context = {
    window: { addEventListener() {} },
    sessionStorage,
    document: {
      getElementById() { return null; },
      querySelector,
      documentElement: { classList: { toggle() {} } },
    },
    location: { hash: "#help/assistant", href: "https://pulse.blasto.dev/#help/assistant" },
    localStorage: { theme: "light", locale: "en" },
    scrollTo() {},
    fetch: (path, options) =>
      app.fetch(new Request("https://pulse.blasto.dev" + path, {
        ...options,
        headers: { ...options.headers, Authorization: "Bearer " + token },
      })),
  };
  await runPage(html, context);
  const panel = elements["#helpPanel"].innerHTML;
  assert.match(panel, /\*\*keep stars\*\* &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(panel, /<strong>keep stars<\/strong>/);
  assert.match(panel, /<h2>Answer<\/h2>/);
  assert.match(panel, /<strong>Export Markdown<\/strong>/);
  assert.match(panel, /<a href="https:\/\/pulse\.blasto\.dev"/);
  assert.match(panel, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(panel, /<img /);
  assert.match(panel, /\[xss\]\(javascript:alert\(1\)\)/);
  assert.doesNotMatch(panel, /href="javascript:/);
});

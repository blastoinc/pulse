// Embeds the vendored blastoinc/branding/ui files in src/blasto-ui.json, so every bundler and Node load them alike.
// Usage: node scripts/sync-ui.js [path to branding/ui]. With a path, the vendored copies are refreshed first.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const vendored = new URL("../src/blasto-ui/", import.meta.url);
const files = ["blasto-ui.css", "blasto-ui.js", "theme-head-snippet.html", "version.json"];

export function bundle() {
  const [css, js, head, version] = files.map(name => readFileSync(new URL(name, vendored), "utf8"));
  return {
    version: JSON.parse(version).version,
    head: head.trim(),
    // Comments are not needed in the page, which is sent uncached.
    css: css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\n/gm, "").trim(),
    js: js.trim(),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const source = process.argv[2];
  if (source) for (const name of files) copyFileSync(source + "/" + name, new URL(name, vendored));
  writeFileSync(new URL("../src/blasto-ui.json", import.meta.url), JSON.stringify(bundle(), null, 2) + "\n");
}

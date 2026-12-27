// Embeds the vendored blastoinc/branding ui and fonts files in src/blasto-ui.json, so every bundler and Node load them alike.
// Usage: node scripts/sync-ui.js [path to branding/ui, next to branding/fonts]. With a path, the vendored copies are refreshed first.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const vendored = new URL("../src/blasto-ui/", import.meta.url);
const files = ["blasto-ui.css", "blasto-ui.js", "theme-head-snippet.html", "version.json"];

const fonts = ["geist-mono.woff2", "geist.woff2", "outfit.woff2"];
// Comments are not needed in the browser.
const styles = css => css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\n/gm, "").trim();

export function bundle() {
  const [css, js, head, version] = files.map(name => readFileSync(new URL(name, vendored), "utf8"));
  return {
    version: JSON.parse(version).version,
    head: head.trim(),
    css: styles(css),
    js: js.trim(),
    // Kept apart from css, because the license page embeds css and may load no file.
    fontCss: styles(readFileSync(new URL("blasto-fonts.css", vendored), "utf8")),
    fonts: Object.fromEntries(fonts.map(name => [name, readFileSync(new URL("fonts/" + name, vendored)).toString("base64")])),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const source = process.argv[2];
  if (source) {
    for (const name of files) copyFileSync(source + "/" + name, new URL(name, vendored));
    copyFileSync(source + "/../fonts/blasto-fonts.css", new URL("blasto-fonts.css", vendored));
    for (const name of fonts) for (const file of [name, name.replace(".woff2", "-LICENSE.txt")])
      copyFileSync(source + "/../fonts/" + file, new URL("fonts/" + file, vendored));
  }
  writeFileSync(new URL("../src/blasto-ui.json", import.meta.url), JSON.stringify(bundle(), null, 2) + "\n");
}

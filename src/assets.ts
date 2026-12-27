import { ask, mapOf, object, oneOf, str } from "./blasto-runtime.ts";
import { pageFiles, type PageFile } from "./ui.ts";
import { digest } from "./types.ts";

// blasto/delivery.blasto decides which files exist and how long a browser may keep them.
const answer = object({
  send: oneOf("file", "unchanged", "none"), file: oneOf("", "app.css", "app.js", "kit.js",
    "fonts/geist-mono.woff2", "fonts/geist.woff2", "fonts/outfit.woff2"), headers: mapOf(str),
});

let hashes: Promise<Map<string, string>> | undefined;
/** The content hash of each file. The files are part of the build, so each is hashed once. */
const contentHashes = () => hashes ??= Promise.all(Object.entries(pageFiles).map(async ([name, body]) =>
  // app.css names each font by the same 16 characters.
  [name, (await digest(body)).slice(0, 16)] as const)).then(all => new Map(all), error => {
  hashes = undefined;
  throw error;
});

/** The address of each file, which changes with its content. */
export async function assetLinks() {
  return Object.fromEntries([...await contentHashes()].map(([name, hash]) =>
    [name, "/assets/" + name + "?v=" + hash])) as Record<PageFile, string>;
}

export async function pageAsset(req: Request) {
  const { pathname: path, searchParams } = new URL(req.url);
  const { send, file, headers } = ask("delivery.asset", {
    path, hash: (await contentHashes()).get(path.slice("/assets/".length)),
    version: searchParams.get("v"), seen: req.headers.get("If-None-Match"),
  }, answer);
  if (send === "unchanged") return new Response(null, { status: 304, headers });
  return send === "file" && file ? new Response(pageFiles[file], { headers }) : new Response(null, { status: 404, headers });
}

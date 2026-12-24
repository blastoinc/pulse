import { ask, mapOf, nullable, str, urlFacts } from "./blasto-runtime.ts";

type LocalMode = { BLASTO_LOCAL_MODE?: string };

/** The origin that browsers use. A proxy may terminate HTTPS before the Node server. */
export function publicOrigin(req: Request) {
  return ask("origin.public", { url: urlFacts(req.url) }, str);
}

/** A session cookie, or a Lax one that survives the redirect back from Core. */
export function sessionCookie(req: Request, env: LocalMode, name: string, value: string, age: number, lax = false) {
  return ask("origin.cookie", {
    name, value, age, lax, local: env.BLASTO_LOCAL_MODE, url: urlFacts(req.url),
  }, str);
}

export function cors(req: Request, env: LocalMode) {
  const origin = req.headers.get("Origin");
  if (!origin) return;
  return ask("origin.cors", {
    origin, parsed: urlFacts(origin), local: env.BLASTO_LOCAL_MODE, url: urlFacts(req.url),
  }, nullable(mapOf(str))) ?? undefined;
}

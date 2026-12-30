import { ask, mapOf, nullable, str, urlFacts } from "./blasto-runtime.ts";
import { refuse } from "./failure.ts";

type LocalMode = { BLASTO_LOCAL_MODE?: string };

/** The origin that browsers use. A proxy may terminate HTTPS before the Node server. */
export function publicOrigin(req: Request) {
  return ask("origin.public", { url: urlFacts(req.url) }, str);
}

/** The address of this Pulse for links in mail, or an empty string when it is unknown. */
export function homeOrigin(req: Request, env: LocalMode & { PULSE_URL?: string }) {
  return ask("origin.home", {
    home: env.PULSE_URL, home_parsed: urlFacts(env.PULSE_URL), local: env.BLASTO_LOCAL_MODE, url: urlFacts(req.url),
  }, str);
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

/** Answer a request, and let trusted pages on this computer read the reply in local mode. */
export async function withCors(req: Request, env: LocalMode, run: () => Promise<Response>) {
  let headers: Record<string, string> | undefined;
  try { headers = cors(req, env); } catch { return refuse(); }
  if (headers && req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  const response = await run();
  if (headers) {
    for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
    response.headers.append("Vary", "Origin");
  }
  return response;
}

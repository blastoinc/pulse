import {
  ask, bool, list, mapOf, maybe, nullable, object, oneOf, pack, str, type Answer,
} from "./blasto-runtime.ts";
import { coreOrigin } from "./core-sso.ts";
import type { CoreLink } from "./trust.ts";
import type { Config } from "./types.ts";

const preference = oneOf("system", "light", "dark");
export type ThemePreference = Answer<typeof preference>;
const plan = object({
  calls: list(object({
    url: str, bound: bool, method: oneOf("GET", "PUT"), headers: mapOf(str),
    body: maybe(object({ theme_preference: preference })),
  })),
  fallback: preference,
});

export function themePreference(input: unknown): ThemePreference {
  return ask("theme.preference", { input }, preference);
}

/**
 * Read or save theme_preference on the employee's Core profile.
 * Uses the shared sign-in session, then the personal Core connection. Without either, or when Core
 * does not answer, synced is false and the browser keeps its own copy.
 */
export async function profileTheme(
  req: Request, env: Config, sid?: string, link?: CoreLink, save?: ThemePreference,
) {
  const { calls, fallback } = ask("theme.plan", {
    sso: coreOrigin(env), sid, link: pack(link), save, cookie: req.headers.get("cookie"),
  }, plan);
  for (const { url, bound, method, headers, body } of calls) {
    const init: RequestInit = {
      method, headers, redirect: "manual", signal: AbortSignal.timeout(2500),
      body: body && JSON.stringify(body),
    };
    let answer: { theme_preference?: unknown } | null = null;
    try {
      const response = env.CORE && bound
        ? await env.CORE.fetch(new Request(url, init)) : await fetch(url, init);
      if (response.ok) answer = await response.json();
    } catch { /* The theme never depends on Core being reachable. */ }
    const theme_preference = ask("theme.reply", { preference: answer?.theme_preference }, nullable(preference));
    if (theme_preference) return { theme_preference, synced: true };
  }
  return { theme_preference: fallback, synced: false };
}

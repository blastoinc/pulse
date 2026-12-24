import { coreOrigin } from "./core-sso.ts";
import type { CoreLink } from "./trust.ts";
import { Failure, record, type Config } from "./types.ts";

export const themePath = "/api/profile/theme";
export type ThemePreference = "system" | "light" | "dark";
const isPreference = (value: unknown): value is ThemePreference =>
  value === "system" || value === "light" || value === "dark";

/** The preference cached in the cookie that Blasto web apps share. */
function cached(req: Request): ThemePreference {
  const value = req.headers.get("cookie")
    ?.match(/(?:^|;\s*)blasto_theme_preference=(system|light|dark)(?:;|$)/)?.[1];
  return isPreference(value) ? value : "system";
}

export function themePreference(input: unknown): ThemePreference {
  if (!isPreference(input)) throw new Failure(400, "Invalid theme");
  return input;
}

/**
 * Read or save theme_preference on the employee's Core profile.
 * Uses the shared sign-in session, then the personal Core connection. Without either, or when Core
 * does not answer, synced is false and the browser keeps its own copy.
 */
export async function profileTheme(
  req: Request, env: Config, sid?: string, link?: CoreLink, save?: ThemePreference,
) {
  const sso = coreOrigin(env);
  const credentials = [
    ...(sso && sid ? [{ origin: sso, token: sid }] : []),
    ...(link ? [link] : []),
  ];
  for (const { origin, token } of credentials) {
    const url = origin + themePath;
    const init: RequestInit = {
      method: save ? "PUT" : "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(2500),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "X-Blasto-Surface": "pulse",
      },
      body: save && JSON.stringify({ theme_preference: save }),
    };
    try {
      const response = env.CORE && origin === sso
        ? await env.CORE.fetch(new Request(url, init)) : await fetch(url, init);
      if (!response.ok) continue;
      const { theme_preference } = record(await response.json());
      if (isPreference(theme_preference)) return { theme_preference, synced: true };
    } catch { /* The theme never depends on Core being reachable. */ }
  }
  return { theme_preference: save ?? cached(req), synced: false };
}

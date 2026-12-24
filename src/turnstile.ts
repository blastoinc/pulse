import { Failure, type Config } from "./types.ts";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const ACTIONS = new Set([
  "setup",
  "register",
  "login",
  "forgot-password",
  "reset-password",
  "waitlist",
]);

function configured(value?: string) {
  return !!value?.trim();
}

export function turnstileSiteKey(env: Config) {
  return env.TURNSTILE_SITE_KEY?.trim() ?? "";
}

/** Enforce when both keys are set, either key is set, or TURNSTILE_REQUIRED is true. */
export function turnstileEnforced(env: Config) {
  return (
    env.TURNSTILE_REQUIRED === "true" ||
    configured(env.TURNSTILE_SITE_KEY) ||
    configured(env.TURNSTILE_SECRET_KEY)
  );
}

export function turnstileAction(action: string) {
  return ACTIONS.has(action) ? action : "";
}

export function clientIp(req: Request) {
  return (
    req.headers.get("CF-Connecting-IP") ||
    req.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    ""
  );
}

export function pageCsp(siteKey: string) {
  if (!siteKey)
    return "default-src 'self'; img-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
  return (
    "default-src 'self'; img-src 'self'; script-src 'unsafe-inline' https://challenges.cloudflare.com; " +
    "style-src 'unsafe-inline'; frame-src https://challenges.cloudflare.com; " +
    "connect-src 'self' https://challenges.cloudflare.com; " +
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  );
}

export async function verifyTurnstile(
  token: unknown,
  env: Config,
  ip: string,
  expectedAction: string,
  hostname: string,
) {
  if (!turnstileEnforced(env)) return;
  const secret = env.TURNSTILE_SECRET_KEY?.trim() ?? "";
  if (!turnstileSiteKey(env) || !secret) throw new Failure(403, "Bot check failed");
  if (typeof token !== "string" || !token.trim() || token.length > 2048)
    throw new Failure(400, "Complete the bot check");
  let result: { success?: unknown; hostname?: unknown; action?: unknown };
  try {
    const response = await fetch(SITEVERIFY, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({
        secret,
        response: token,
        ...(ip ? { remoteip: ip } : {}),
      }),
    });
    if (!response.ok) throw new Error("siteverify");
    result = await response.json();
  } catch {
    throw new Failure(403, "Bot check failed");
  }
  if (
    result.success !== true ||
    result.action !== expectedAction ||
    typeof result.hostname !== "string" ||
    result.hostname.toLowerCase() !== hostname.toLowerCase()
  )
    throw new Failure(403, "Bot check failed");
}

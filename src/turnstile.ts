import { ask, either, mapOf, no, object, oneOf, str, yes } from "./blasto-runtime.ts";
import type { Config } from "./types.ts";

const plan = either(
  object({ check: no }),
  object({ check: yes, url: oneOf("https://challenges.cloudflare.com/turnstile/v0/siteverify"), fields: mapOf(str) }),
);

/** Run the bot check that blasto/turnstile.blasto requires for this action. */
export async function verifyTurnstile(token: unknown, env: Config, req: Request, action: string) {
  const step = ask("turnstile.plan", {
    action, token, site: env.TURNSTILE_SITE_KEY, secret: env.TURNSTILE_SECRET_KEY, required: env.TURNSTILE_REQUIRED,
    connecting_ip: req.headers.get("CF-Connecting-IP"), forwarded_for: req.headers.get("X-Forwarded-For"),
  }, plan);
  if (!step.check) return;
  let result: Record<string, unknown> | null = null;
  try {
    const response = await fetch(step.url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams(step.fields),
    });
    if (response.ok) result = await response.json();
  } catch { /* the rule refuses a missing result */ }
  ask("turnstile.reply", {
    ok: !!result, success: result?.success, action: result?.action, hostname: result?.hostname,
    expected: action, host: new URL(req.url).hostname,
  }, yes);
}

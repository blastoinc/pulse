import { call, oneOf } from "./blasto-runtime.ts";
import type { Config } from "./types.ts";

/** Run the bot check in blasto/turnstile.blasto. Throws when it refuses the request. */
export async function verifyTurnstile(token: unknown, env: Config, req: Request, action: string) {
  await call("turnstile.check", {
    action, token, site: env.TURNSTILE_SITE_KEY, secret: env.TURNSTILE_SECRET_KEY, required: env.TURNSTILE_REQUIRED,
    connecting_ip: req.headers.get("CF-Connecting-IP"), forwarded_for: req.headers.get("X-Forwarded-For"),
    host: new URL(req.url).hostname,
  }, oneOf("skipped", "passed"));
}

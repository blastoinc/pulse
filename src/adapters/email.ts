import { ask, bool, call, either, object, oneOf, str } from "../blasto-runtime.ts";
import type { Config } from "../types.ts";

/** Mail through SMTP. blasto/mail.blasto writes and sends each message. */
export function smtp(env: Record<string, string | undefined>): NonNullable<Config["MAIL"]> {
  const server = ask("mail.server", {
    host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_SECURE, user: !!env.SMTP_USER,
  }, either(oneOf("invalid"), object({ url: str, relay: bool })));
  if (server === "invalid") throw Error("SMTP config");
  const { url, relay } = server;
  const access = { SMTP_URL: url, SMTP_USER: env.SMTP_USER, SMTP_PASSWORD: env.SMTP_PASS };
  return async mail => {
    const answer = await call("mail.send", { relay, ...mail }, either(oneOf("sent"), object({ error: str })), access);
    if (answer !== "sent") throw Error("SMTP: " + answer.error);
  };
}

import { connect } from "node:net";
import { connect as secureConnect } from "node:tls";
import { Buffer } from "node:buffer";
import type { Config } from "../types.ts";

export function smtp(env: Record<string, string | undefined>): NonNullable<Config["MAIL"]> {
  const secure = env.SMTP_SECURE === "true";
  const host = env.SMTP_HOST;
  const port = Number(env.SMTP_PORT || (secure ? 465 : 25));
  if (!host || (env.SMTP_USER && !secure)) throw Error("SMTP config");
  return async (from, to, raw) => {
    if ([from, to].some(address => /[<>\s\x00-\x1f]/.test(address))) throw Error("SMTP address");
    const socket = secure ? secureConnect({ host, port, servername: host }) : connect({ host, port });
    socket.setTimeout(15000, () => socket.destroy(Error("SMTP timeout")));
    socket.setEncoding("utf8");
    const chunks = socket[Symbol.asyncIterator]();
    let buffer = "";
    async function command(line: string | null, ...codes: number[]) {
      if (line !== null) socket.write(line + "\r\n");
      for (;;) {
        const end = buffer.indexOf("\r\n");
        if (end < 0) {
          const chunk = await chunks.next();
          if (chunk.done || buffer.length > 65536) throw Error("SMTP protocol");
          buffer += chunk.value;
          continue;
        }
        const reply = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (!codes.includes(Number(reply.slice(0, 3)))) throw Error("SMTP rejected");
        if (reply[3] !== "-") return;
      }
    }
    try {
      await command(null, 220);
      await command("EHLO localhost", 250);
      if (env.SMTP_USER) {
        const auth = Buffer.from("\0" + env.SMTP_USER + "\0" + (env.SMTP_PASS ?? ""));
        await command("AUTH PLAIN " + auth.toString("base64"), 235);
      }
      await command("MAIL FROM:<" + from + ">", 250);
      await command("RCPT TO:<" + to + ">", 250, 251);
      await command("DATA", 354);
      await command(raw.replace(/\r\n?|\n/g, "\r\n").replace(/^\./gm, "..") + "\r\n.", 250);
      socket.end("QUIT\r\n");
    } finally { socket.destroy(); }
  };
}

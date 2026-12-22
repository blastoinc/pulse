import type { HelpRequest } from "./help.ts";
import type { Language } from "./i18n/languages.ts";
import {
  Failure,
  record,
  value,
  type Config,
  type EmailNotice,
  type LicenseStatus,
  type ResearchInput,
  type Settings,
  type VibeHandoffBundle,
} from "./types.ts";
import { generate, opportunity } from "./research.ts";

export function endpoint(input: unknown) {
  const url = value(input);
  if (!url) return "";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Failure(400, "Invalid service URL");
  }
  if (
    parsed.origin !== url.replace(/\/$/, "") ||
    !(
      parsed.protocol === "https:" ||
      (["localhost", "127.0.0.1"].includes(parsed.hostname) &&
        parsed.protocol === "http:")
    )
  )
    throw new Failure(400, "Use an HTTPS origin");
  return parsed.origin;
}
async function call(
  base: string,
  path: string,
  token?: string,
  payload?: unknown,
) {
  const response = await fetch(endpoint(base) + path, {
    method: payload ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  if (!response.ok) throw new Error("Service unavailable");
  return response;
}
export class Client {
  env: Config;
  outbox: EmailNotice[] = [];
  constructor(env: Config) {
    this.env = env;
  }
  async askHelp(origin: string, token: string, request: HelpRequest) {
    try {
      const response = await call(origin, "/api/help/ask", token, request);
      const body = record(await response.json());
      if (body.ok === false || body.ai_configured !== true ||
          typeof body.answer !== "string" || !body.answer.trim()) return null;
      const result = {
        answer: body.answer.trim(),
        ai_configured: true,
        provider: value(body.provider ?? "") || null,
        model: value(body.model ?? "") || null,
      };
      if ([result.answer, result.provider, result.model].some((v) => v?.includes(token)))
        return null;
      return result;
    } catch {
      return null;
    }
  }
  async research(
    r: ResearchInput,
    workspace: string,
    s: Settings,
    lang: Language,
  ) {
    if (s.core_url)
      try {
        const res = await call(
          s.core_url,
          "/api/v1/ai/route",
          s.core_url === endpoint(this.env.CORE_URL)
            ? this.env.CORE_API_TOKEN
            : undefined,
          {
            api_version: "1",
            task: "pulse.research",
            locale: lang,
            model: r.model,
            input: r,
          },
        );
        const body = record(await res.json());
        const items = record(body.result ?? body).opportunities;
        if (Array.isArray(items) && items.length && items.length <= 20)
          return {
            source: "core" as const,
            items: items.map((item) =>
              opportunity(record(item), workspace, undefined, lang),
            ),
          };
      } catch {
        console.warn("Blasto Core unavailable. Using offline research.");
      }
    return { source: "offline" as const, items: generate(r, workspace, lang) };
  }
  async send(bundle: VibeHandoffBundle, s: Settings) {
    if (!s.vibe_url) return { sent: false, bundle };
    try {
      const response = await call(
        s.vibe_url,
        "/api/projects/import",
        s.vibe_url === endpoint(this.env.VIBE_URL)
          ? this.env.VIBE_API_TOKEN
          : undefined,
        bundle,
      );
      return {
        sent: true,
        bundle,
        result: await response.json().catch(() => null),
      };
    } catch {
      throw new Failure(502, "Blasto Vibe import failed");
    }
  }
  async license(created: number): Promise<LicenseStatus> {
    if (!this.env.ADMIN_URL) {
      const end = created + 14 * 86400000;
      return {
        source: "local",
        status: end > Date.now() ? "trial" : "expired",
        expires_at: new Date(end).toISOString(),
      };
    }
    try {
      const res = await call(
        this.env.ADMIN_URL,
        "/api/license/status?service=blasto-pulse",
        this.env.ADMIN_API_TOKEN,
      );
      const body = record(await res.json());
      const license = record(body.license ?? body);
      if (typeof license.status === "string")
        return {
          source: "admin",
          status: license.status,
          expires_at: value(license.expires_at ?? "") || null,
        };
    } catch {}
    return { source: "unavailable", status: "unknown", expires_at: null };
  }
  async mail(n: EmailNotice) {
    if (!this.env.EMAIL) {
      this.outbox.push(n);
      if (this.outbox.length > 100) this.outbox.shift();
      return;
    }
    const { EmailMessage } = await import("cloudflare:email");
    const from = this.env.EMAIL_FROM ?? "pulse@blasto.dev";
    const raw = [
      "From: Blasto Pulse <" + from + ">",
      "To: " + n.to,
      "Subject: " + n.subject,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "",
      n.text,
    ].join("\r\n");
    await this.env.EMAIL.send(new EmailMessage(from, n.to, raw));
  }
}

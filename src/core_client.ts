import {
  ask, bool, dict, either, errorStatus, copy, list, mapOf, maybe, nullable, num, object, oneOf, pack, str, urlFacts, yes,
} from "./blasto-runtime.ts";
import { RulesFailure } from "./failure.ts";
import { topicOf } from "./feeds.ts";
import type { HelpRequest } from "./help.ts";
import { render } from "./i18n/catalog.ts";
import type { Language } from "./i18n/languages.ts";
import {
  Failure,
  type Body,
  type Config,
  type EmailNotice,
  type LicenseStatus,
  type PublicCitation,
  type ResearchInput,
  type Settings,
  type User,
  type VibeHandoffBundle,
} from "./types.ts";
import { citation, generate, opportunity, researchFields } from "./research.ts";

const origins = new Map<unknown, string>();
/** An allowed service origin, or an empty string when none is given. */
export function endpoint(input: unknown) {
  let origin = origins.get(input);
  if (origin === undefined) {
    origin = ask("origin.service", { input, parsed: urlFacts(input) }, str);
    if (origins.size >= 50) origins.clear();
    if (typeof input !== "object") origins.set(input, origin);
  }
  return origin;
}

const request = object({
  url: str, method: oneOf("GET", "POST"), timeout: num, redirect: oneOf("error", "manual"), headers: mapOf(str),
});
/** The person that a Vibe import belongs to. */
export type Sender = Pick<User, "id" | "email" | "name" | "core_sub">;

/** Send one request to a Blasto service. With home set, the token only goes to that origin. A sender marks a Vibe import. */
export async function serviceRequest(
  base: string,
  path: string,
  token?: string,
  payload?: unknown,
  pulse = false,
  home?: string,
  sender?: Sender,
) {
  const { url, method, timeout, redirect, headers } = ask("origin.call", {
    base, parsed: urlFacts(base), path, token, home, pulse, payload: !!payload,
    service: sender && "vibe", user: pack(sender),
  }, request);
  return fetch(url, {
    method,
    redirect,
    signal: AbortSignal.timeout(timeout),
    headers,
    body: payload ? JSON.stringify(payload) : undefined,
  });
}

/** A reply as JSON, or undefined when the service failed or sent something else. */
async function reply(task: Promise<Response>): Promise<any> {
  try {
    const response = await task;
    return response.ok ? await response.json() : undefined;
  } catch (error) {
    if (error instanceof RulesFailure) throw error;
  }
}
/** Text from a service, bounded so that any reply fits into one question to the rules. */
const excerpt = (value: unknown) => typeof value === "string" ? value.slice(0, 1000) : undefined;
let warnedInviteOverride = false;

export class SignupError extends Failure {
  retryAfter?: string;
}
const signupError = object({ error: object({ status: errorStatus, code: str, retry: maybe(str) }) });
function refuse({ error }: { error: { status: number; code: string; retry?: string } }): never {
  const failure = new SignupError(error.status, error.code);
  failure.retryAfter = error.retry;
  throw failure;
}
const task = object({
  api_version: oneOf("1"), task: oneOf("pulse.research"), locale: oneOf("en", "es"), model: str,
  input: object({ ...researchFields, system_context: maybe(str) }), public_evidence: list(citation),
});

// Core may return a large collection of opportunities. Check the envelope
// independently of the records, which are passed to Blasto one at a time.
function researchEnvelope(body?: Body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { result, opportunities, ...envelope } = body;
  return pack(envelope);
}
const done = object({ done: yes });
const pending = object({ request: object({ id: str, status: oneOf("pending") }) });

export class Client {
  env: Config;
  outbox: EmailNotice[] = [];
  constructor(env: Config) {
    this.env = env;
    if (env.BLASTO_INVITE_CODES?.trim() && !warnedInviteOverride) {
      warnedInviteOverride = true;
      console.warn("BLASTO_INVITE_CODES enables offline/CI override mode. Pulse skips Admin invite redemption.");
    }
  }
  private admin(use: "signup" | "status") {
    const { ADMIN_API_URL: api, BLASTO_ADMIN_URL: admin, ADMIN_URL: legacy } = this.env;
    return ask("origin.admin", { use, api, admin, legacy }, str);
  }
  /** Post to Admin once. A redemption is never retried because each success consumes a use. */
  private async signup(path: "invites/redeem" | "waitlist", payload: object, secret?: string) {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (secret) headers.set("X-Blasto-Service-Secret", secret);
    let status = 0;
    let retry: string | null = null;
    let body: any;
    try {
      const origin = endpoint(this.admin("signup"));
      const response = await fetch(origin + "/api/v1/" + path, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
        headers,
        body: JSON.stringify(payload),
      });
      status = response.status;
      retry = response.headers.get("Retry-After");
      body = await response.json();
    } catch (error) {
      if (error instanceof RulesFailure) throw error;
    }
    return {
      path, status, retry, body: pack(body), data: pack(body?.data), request: pack(body?.data?.request),
    };
  }
  async redeem(input: unknown, email: string) {
    const plan = ask("auth.invite", {
      email, code: typeof input === "string" ? input.toUpperCase() : undefined,
      override: this.env.BLASTO_INVITE_CODES?.toUpperCase(), secret: this.env.BLASTO_INVITE_SERVICE_SECRET,
    }, either(done, either(signupError, object({ payload: mapOf(str), secret: str }))));
    if ("error" in plan) refuse(plan);
    if ("done" in plan) return;
    const answer = await this.signup("invites/redeem", plan.payload, plan.secret);
    const result = ask("client.signup", answer, either(done, signupError));
    if ("error" in result) refuse(result);
  }
  async waitlist(b: Body, lang: Language) {
    const form = ask("client.waitlist", { b: pack(b), lang }, mapOf(str));
    const result = ask("client.signup", await this.signup("waitlist", form), either(pending, signupError));
    if ("error" in result) refuse(result);
    return result;
  }
  async askHelp(origin: string, token: string, request: HelpRequest) {
    const body = await reply(serviceRequest(origin, "/api/help/ask", token, request));
    return ask("client.help", { body: pack(body), token }, nullable(object({
      answer: str, ai_configured: yes, provider: nullable(str), model: nullable(str),
    })));
  }
  async research(
    r: ResearchInput, workspace: string, s: Settings, lang: Language,
    evidence: PublicCitation[] = [], context = "",
  ) {
    let incident: "error" | "invariant" | undefined;
    if (s.core_url) {
      let status = 0;
      let body: any;
      try {
        const payload = ask("client.task", { data: pack(r), lang, evidence, context }, task);
        const response = await serviceRequest(
          s.core_url, "/api/v1/ai/route", this.env.CORE_API_TOKEN, payload, false, this.env.CORE_URL ?? "");
        status = response.status;
        if (response.ok) body = await response.json();
      } catch (error) {
        if (error instanceof RulesFailure) throw error;
      }
      const items = (body?.result ?? body)?.opportunities;
      const plan = ask("client.research", {
        status, ok: status >= 200 && status < 300, count: Array.isArray(items) ? items.length : 0,
        body: researchEnvelope(body), result: researchEnvelope(body?.result),
      }, object({ use: bool, incident: maybe(oneOf("error", "invariant")) }));
      if (plan.use) {
        try {
          return {
            source: "core" as const, incident: undefined,
            items: items.map((item: Body) => opportunity(
              ask("feeds.core", { item: pack(item), evidence, topic: topicOf(r) }, dict), workspace, undefined, lang,
            )),
          };
        } catch (error) {
          if (error instanceof RulesFailure) throw error;
        }
      }
      incident = plan.incident;
      console.warn("Blasto Core unavailable. Using offline research.");
    }
    return { source: "offline" as const, incident, items: generate(r, workspace, lang, evidence) };
  }
  async send(bundle: VibeHandoffBundle, s: Settings, sender: Sender) {
    if (!ask("workspace.vibe", { settings: pack(s) }, bool)) return { sent: false, bundle };
    const token = this.env.VIBE_API_TOKEN;
    let response: Response | undefined;
    try {
      response = await serviceRequest(
        s.vibe_url, "/api/projects/import", token, bundle, false, this.env.VIBE_URL ?? "", sender);
    } catch (error) {
      if (error instanceof RulesFailure) throw error;
    }
    const result: any = await response?.json().catch(() => null);
    ask("client.vibe", {
      ok: response?.ok, status: response?.status ?? 0, token,
      error: excerpt(result?.error?.message ?? result?.error), message: excerpt(result?.message),
    }, yes);
    const page = excerpt(result?.url);
    const open = ask("origin.page", {
      base: s.vibe_url, parsed: urlFacts(s.vibe_url), page, page_parsed: urlFacts(page),
    }, nullable(str));
    return { sent: true, bundle, result, ...(open && { open }) };
  }
  async license(created: number): Promise<LicenseStatus> {
    if (this.env.licenseStatus) return this.env.licenseStatus();
    const admin = this.admin("status");
    const body = admin && await reply(serviceRequest(
      admin, "/api/license/status?service=blasto-pulse", this.env.ADMIN_API_TOKEN));
    return ask("client.license", {
      local: !admin, created, now: Date.now(), license: pack(body?.license ?? body),
    }, object({ source: oneOf("local", "admin", "unavailable"), status: str, expires_at: nullable(str) }));
  }
  /** Tell the person who started a research run that it is ready. */
  async notify(to: string, count: number, lang: Language) {
    const { subject, text } = ask("client.notice", { count }, object({ subject: copy, text: copy }));
    await this.mail({ to, subject: render(lang, subject), text: render(lang, text) });
  }
  async mail(n: EmailNotice) {
    if (!this.env.MAIL) {
      this.outbox.push(n);
      if (this.outbox.length > 100) this.outbox.shift();
      return;
    }
    const { from, raw } = ask("client.mail", { from: this.env.EMAIL_FROM, ...n }, object({ from: str, raw: str }));
    await this.env.MAIL(from, n.to, raw);
  }
}

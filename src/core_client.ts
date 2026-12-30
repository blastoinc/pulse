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

export class SignupError extends Failure {
  retryAfter?: string;
}
/** Why an account cannot be created. The code names the message in the catalogs. */
export const refusal = object({ status: errorStatus, code: str, retry: maybe(str) });
export function refuse(error: { status: number; code: string; retry?: string }): never {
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
export class Client {
  env: Config;
  outbox: EmailNotice[] = [];
  constructor(env: Config) {
    this.env = env;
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
  /** Tell the person who started a research run that it is ready. */
  async notify(to: string, count: number, lang: Language, origin: string) {
    const { subject, text } = ask("client.notice", { count, origin }, object({ subject: copy, text: copy }));
    await this.mail({ to, subject: render(lang, subject), text: render(lang, text) });
  }
  async mail(n: EmailNotice) {
    if (!this.env.MAIL) {
      this.outbox.push(n);
      if (this.outbox.length > 100) this.outbox.shift();
      return;
    }
    await this.env.MAIL({ from: this.env.EMAIL_FROM, ...n });
  }
}

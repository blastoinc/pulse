import {
  ask, bool, dict, either, errorStatus, list, mapOf, maybe, nullable, object, oneOf, pack, positions, str, type Answer,
} from "./blasto-runtime.ts";
import { serviceRequest } from "./core_client.ts";
import { RulesFailure } from "./failure.ts";
import { Failure, type Body } from "./types.ts";

export interface CoreLink {
  origin: string;
  token: string;
  bot_id?: string;
}

const base = "/api/trust";
export class TrustFailure extends Failure {
  code: string;
  details: Body;
  constructor(status = 502, code = "unavailable", details: Body = {}) {
    super(status, "trust." + code);
    this.code = code;
    this.details = details;
  }
}

const guardrails = object({
  api_version: oneOf("v1"), base: oneOf(base), risk_tiers: bool, approvals: bool, hard_caps: bool, audit: bool,
  undo: bool, scoped_leases: bool, secret_redaction: bool, kill_switch: bool, dry_run: bool, circuit_breakers: bool,
});
const refusal = object({ error: object({ status: errorStatus, code: str, details: maybe(list(str)) }) });
const call = object({
  path: str, fields: list(str), query: mapOf(str), body: maybe(dict), rule: oneOf("", "alerts", "valid"), csv: bool,
});
type Call = Answer<typeof call>;
// Only an audit download skips the credential filter, so no other reply may ask for one.
const download = object({ headers: mapOf(str) });
const accepted = object({});

/** The guardrails that Core reports, or null without a compatible Core. */
export async function discover(link?: CoreLink) {
  if (!link) return null;
  let ok = false;
  let data: any;
  try {
    const response = await serviceRequest(link.origin, "/api/capabilities", undefined, undefined, true);
    ok = response.ok;
    data = await response.json();
  } catch (error) {
    if (error instanceof RulesFailure) throw error;
  }
  return ask("trust.discover", {
    ok, api_version: data?.api_version, block: pack(data?.capabilities?.trust_guardrails),
  }, nullable(guardrails));
}

/** Copy the listed fields without credentials. Lists go to the rules in parts, so an audit can be long. */
function clean(data: Body, fields: string[], secrets: string[], preserveNull: boolean) {
  const cleaned = (value: unknown) => {
    const answer = ask("trust.clean", { doc: value, secrets }, either(refusal, object({ clean: value => value })));
    if ("error" in answer) throw new TrustFailure(answer.error.status, answer.error.code);
    return dict(answer.clean);
  };
  // Wrap each value in an object so its own field name is checked too.
  const one = (key: string, value: unknown) => {
    const { [key]: found, ...rest } = cleaned({ [key]: value });
    // Cleaning removes fields, but never adds one or drops a list item.
    if (Object.keys(rest).length || (Array.isArray(value) && (!Array.isArray(found) || found.length !== value.length)))
      throw new RulesFailure();
    return found;
  };
  const result: Body = {};
  for (const key of fields) {
    const value = data[key];
    if (value === undefined || (value === null && !preserveNull)) continue;
    if (!Array.isArray(value)) {
      result[key] = one(key, value);
      continue;
    }
    const all: unknown[] = [];
    for (let i = 0, end; i < value.length; i = end) {
      let size = 0;
      for (end = i; end < value.length && (end === i || size < 100000); end++)
        size += JSON.stringify(value[end]).length;
      all.push(...one(key, value.slice(i, end)) as unknown[]);
    }
    result[key] = all;
  }
  return result;
}

/**
 * One call takes at most 1,000 alerts, so send longer lists in batches. The rules only compare alerts within a
 * batch, so every copy of an ID goes in the same one. IDs stay in the order of their first place.
 */
function latest(alerts: Body[]): Body[] {
  const limit = 1000;
  const pick = (batch: Body[]) =>
    ask("trust.latest", { ids: batch.map(alert => alert.id ?? null) }, positions(batch.length)).map(i => batch[i]);
  const copies = new Map<string, Body[]>();
  for (const alert of alerts) {
    const id = JSON.stringify(alert.id ?? null);
    const found = copies.get(id);
    if (found) found.push(alert);
    else copies.set(id, [alert]);
  }
  const result: Body[] = [];
  let batch: Body[] = [];
  for (let same of copies.values()) {
    while (same.length > limit) {
      const kept = pick(same.slice(0, limit));
      // One ID has one latest state. Any other answer would also repeat this loop forever.
      if (kept.length !== 1) throw new RulesFailure();
      same = [...kept, ...same.slice(limit)];
    }
    if (batch.length + same.length > limit) {
      result.push(...pick(batch));
      batch = [];
    }
    batch.push(...same);
  }
  return [...result, ...pick(batch)];
}

async function request(link: CoreLink, { path, fields, query, body, rule, csv }: Call) {
  const secrets = [link.token];
  if (typeof body?.lease_token === "string") secrets.push(body.lease_token);
  let status = 0;
  let type: string | null = null;
  let text = "";
  let result: any;
  try {
    const search = String(new URLSearchParams(query));
    const response = await serviceRequest(
      link.origin, base + "/" + path + (search && "?" + search), link.token, body, true);
    status = response.status;
    type = response.headers.get("Content-Type");
    text = await response.text();
    if (!csv || status !== 200) result = JSON.parse(text);
  } catch (error) {
    if (error instanceof RulesFailure) throw error;
  }
  const answer = ask("trust.reply", {
    // CSV doubles each quote.
    status, type, csv, rule, echoed: [link.token, link.token.replaceAll('"', '""')].some(token => text.includes(token)),
    api_version: result?.api_version, ok: result?.ok, code: result?.code, valid: result?.valid,
    alerts: Array.isArray(result?.alerts) && result.alerts.every((alert: unknown) => pack(alert)),
  }, either(refusal, csv && status === 200 ? download : accepted));
  if ("error" in answer) {
    const { status, code, details } = answer.error;
    throw new TrustFailure(status, code, details && clean(result, details, secrets, false));
  }
  if ("headers" in answer) return new Response(text, { headers: answer.headers as Record<string, string> });
  const view = clean(result, fields, secrets, true);
  if (rule === "alerts") view.alerts = latest(view.alerts as Body[]);
  return view;
}

export async function reportIncident(link: CoreLink | undefined, signal: "error" | "invariant") {
  if (!link?.bot_id) return;
  try {
    const plan = ask("trust.incident", {
      signal, bot_id: link.bot_id, flags: pack(await discover(link)),
    }, nullable(call));
    if (plan) await request(link, plan);
  } catch {
    // A failed report must never cause another signal or change offline provenance.
    console.warn("Pulse incident reporting unavailable");
  }
}

export async function trustRoute(link: CoreLink | undefined, method: string, url: URL, b: Body) {
  const flags = await discover(link);
  // Keep the first value of each name, like URLSearchParams.get.
  const query: Record<string, string> = {};
  for (const [name, value] of [...url.searchParams].slice(0, 100)) query[name] ??= value;
  const plan = ask("trust.plan", {
    method, path: url.pathname, query: pack(query), b: pack(b), flags: pack(flags), bot_id: link?.bot_id,
  }, either(refusal, either(
    object({ view: object({ trust_guardrails: nullable(guardrails), bot_id: maybe(str) }) }),
    // The rules must say that no lease needs checking, so a lost check never passes.
    object({ verify: nullable(call), call }),
  )));
  if ("error" in plan) throw new TrustFailure(plan.error.status, plan.error.code);
  if ("view" in plan) return plan.view;
  if (plan.verify) await request(link!, plan.verify);
  return request(link!, plan.call);
}

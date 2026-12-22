import { serviceRequest } from "./core_client.ts";
import { Failure, record, required, strings, value, type Body } from "./types.ts";

export interface CoreLink {
  origin: string;
  token: string;
  bot_id?: string;
}

const coreVersion = "2026-12-22";
const base = "/api/trust";
const features = [
  "risk_tiers", "approvals", "hard_caps", "audit", "undo", "scoped_leases",
  "secret_redaction", "kill_switch", "dry_run", "circuit_breakers",
] as const;
type Feature = typeof features[number];
const codes = [
  "invalid_request", "unauthorized", "forbidden", "carplay_forbidden",
  "invalid_lease", "not_found", "approval_required", "approval_invalid",
  "paused", "breaker_open", "undo_unavailable", "cap_exceeded",
];
export class TrustFailure extends Failure {
  code: string;
  details: Body;
  constructor(status = 502, code = "unavailable", details: Body = {}) {
    super(status, "trust." + code);
    this.code = code;
    this.details = details;
  }
}
function invalid(): never {
  throw new TrustFailure(400, "invalid_request");
}

export async function discover(link?: CoreLink) {
  if (!link) return null;
  try {
    const response = await serviceRequest(link.origin, "/api/capabilities", undefined, undefined, true);
    if (!response.ok) return null;
    const data = record(await response.json());
    const block = record(record(data.capabilities).trust_guardrails);
    if (data.api_version !== coreVersion || block.api_version !== "v1" || block.base !== base)
      return null;
    const flags = Object.fromEntries(
      features.map(key => [key, block[key] === true]),
    ) as Record<Feature, boolean>;
    return { api_version: "v1", base, ...flags };
  } catch {
    return null;
  }
}

function select(data: Body, fields: string, preserveNull = false) {
  return Object.fromEntries(fields.split(" ")
    .filter(k => data[k] !== undefined && (preserveNull || data[k] !== null))
    .map(k => [k, data[k]]));
}

// Core owns redaction. Also discard credential fields and reject echoed bearers,
// including nested values in previews and audit entries.
function clean(data: Body, secrets: string[]): Body {
  const text = JSON.stringify(data, (key, item) => {
    if (/^(?:authorization|cookie|password|secret|(?:api|private)[_-]?key|(?:\w+[_-])?token)$/i.test(key))
      return undefined;
    if (typeof item === "string" && secrets.some(s => item.includes(s))) throw new TrustFailure();
    return item;
  });
  if (secrets.some(s => text.includes(JSON.stringify(s).slice(1, -1)))) throw new TrustFailure();
  return JSON.parse(text);
}

async function request(link: CoreLink, path: string, fields: string, body?: Body, csv = false) {
  try {
    const response = await serviceRequest(link.origin, base + "/" + path, link.token, body, true);
    if (response.status === 200 && csv) {
      if (!/^text\/csv\b/i.test(response.headers.get("Content-Type") ?? "")) throw new TrustFailure();
      const text = await response.text();
      if (text.includes(link.token)) throw new TrustFailure();
      return new Response(text, { headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="pulse-audit.csv"',
        "Cache-Control": "no-store",
      } });
    }
    const secrets = [link.token];
    if (typeof body?.lease_token === "string") secrets.push(body.lease_token);
    const result = record(await response.json());
    if (result.api_version !== "v1") throw new TrustFailure();
    if (result.ok === false && !response.ok) {
      const code = String(result.code);
      if (codes.includes(code)) {
        const details = code === "cap_exceeded"
          ? clean(select(result, "headroom alerts frozen metric"), secrets) : {};
        throw new TrustFailure(response.status, code, details);
      }
    }
    if (response.status !== 200 || result.ok !== true) throw new TrustFailure();
    return clean(select(result, fields, true), secrets);
  } catch (e) {
    if (e instanceof TrustFailure) throw e;
    throw new TrustFailure();
  }
}

export async function reportIncident(link: CoreLink | undefined, signal: "error" | "invariant") {
  if (!link?.bot_id) return;
  try {
    if ((await discover(link))?.circuit_breakers)
      await request(link, "breakers/signals", "tripped", {
        bot_id: link.bot_id, service: "pulse", signal, source: "pulse",
      });
  } catch {
    // A failed report must never cause another signal or change offline provenance.
    console.warn("Pulse incident reporting unavailable");
  }
}

const auditFields = "actor bot tenant action risk_tier surface from to q limit";
function query(url: URL, keys: string) {
  const params = new URLSearchParams();
  for (const key of keys.split(" ")) {
    const v = url.searchParams.get(key);
    if (v) params.set(key, v);
  }
  const encoded = params.toString();
  return encoded ? "?" + encoded : "";
}
function segment(raw: string) {
  try {
    const decoded = decodeURIComponent(raw);
    if (!decoded.trim() || decoded === "." || decoded === "..") invalid();
    return encodeURIComponent(decoded);
  } catch {
    return invalid();
  }
}
function reason(body: Body, mandatory = false) {
  const text = value(body.reason);
  if (text.length > 1000 || (mandatory && !text)) invalid();
  return text ? { reason: text } : {};
}

export async function trustRoute(link: CoreLink | undefined, method: string, url: URL, b: Body) {
  const path = url.pathname.slice(base.length + 1);
  const flags = await discover(link);
  if (method === "GET" && path === "capabilities")
    return { trust_guardrails: flags, bot_id: link?.bot_id };
  if (!link || !flags) throw new TrustFailure(503);
  function requireFlags(...keys: Feature[]) {
    if (!keys.every(k => flags?.[k])) throw new TrustFailure(503);
  }
  const surface = "pulse";
  if (method === "GET") {
    switch (path) {
      case "breakers": {
        requireFlags("circuit_breakers");
        const result = await request(link, path, "rules alerts");
        if (result instanceof Response || !Array.isArray(result.alerts)) throw new TrustFailure();
        const alerts = result.alerts.map(record);
        result.alerts = [...new Map(alerts.map(a => [a.id, a])).values()];
        return result;
      }
      case "kill-switch":
        requireFlags("kill_switch");
        return request(link, path, "paused stops");
      case "caps":
        requireFlags("hard_caps");
        return request(link, path, "policies");
      case "usage":
        requireFlags("hard_caps");
        return request(link, path + query(url, "bot_id"), "headroom alerts frozen");
      case "approvals":
        requireFlags("approvals", "secret_redaction");
        return request(link, path + "?status=pending&risk_tier=high_risk", "approvals");
      case "audit":
      case "audit/export": {
        requireFlags("audit", "secret_redaction");
        const exporting = path === "audit/export";
        const format = url.searchParams.get("format") || "json";
        if (exporting && !["json", "csv"].includes(format)) invalid();
        return request(link, path + query(url, auditFields + (exporting ? " format" : "")),
          "entries", undefined, exporting && format === "csv");
      }
    }
  }
  if (method !== "POST") throw new TrustFailure(404, "not_found");
  switch (path) {
    case "breakers/signals":
      requireFlags("circuit_breakers");
      if (b.signal !== "error" && b.signal !== "invariant") invalid();
      return request(link, path, "rule tripped", {
        bot_id: required(b.bot_id), service: required(b.service), signal: b.signal, source: "pulse",
      });
    case "kill-switch/pause":
    case "kill-switch/resume": {
      requireFlags("kill_switch");
      const scope = required(b.scope);
      if (!["bot", "user", "store", "org"].includes(scope)) invalid();
      return request(link, path, "stop drained resumed", {
        scope, scope_id: scope === "user" ? undefined : required(b.scope_id),
        surface, ...reason(b, path.endsWith("/resume")),
      });
    }
    case "redact":
      requireFlags("secret_redaction");
      if (!Object.hasOwn(b, "value")) invalid();
      return request(link, path, "value", { value: b.value });
    case "leases/verify":
    case "dry-run": {
      const preview = path === "dry-run";
      if (preview) requireFlags("dry_run", "secret_redaction");
      const context: Body = { surface };
      for (const key of ["bot_id", "task_id", "store_id", "org_id"])
        if (b[key] != null) context[key] = required(b[key]);
      const action = preview ? required(b.action) : "";
      if (b.risk_tier != null) requireFlags("risk_tiers");
      if (!preview || b.lease_token != null) {
        requireFlags("scoped_leases");
        if (preview && !/^[a-z_]+\.[a-z_]+$/.test(action)) invalid();
        const scopes = preview ? [action.replace(".", ":")] : strings(b.scopes);
        if (!scopes.length || scopes.some(s => !/^[a-z_]+:[a-z_]+$/.test(s))) invalid();
        if (!context.bot_id || !context.task_id) invalid();
        context.lease_token = required(b.lease_token);
        const result = await request(link, "leases/verify", "valid lease", { ...context, scopes });
        if (result instanceof Response || result.valid !== true)
          throw new TrustFailure(403, "invalid_lease");
        if (!preview) return result;
      }
      return request(link, path, "action risk_tier decision code headroom preview side_effects", {
        action, ...context, ...select(b, "payload risk_tier usage approval_id"),
      });
    }
  }
  const match = /^(breakers|approvals|audit|leases)\/([^/]+)\/(reset|approve|deny|undo|revoke)$/.exec(path);
  if (match) {
    const [, resource, raw, operation] = match;
    const target = resource + "/" + segment(raw) + "/" + operation;
    switch (resource + "/" + operation) {
      case "breakers/reset":
        requireFlags("circuit_breakers");
        return request(link, target, "rule", { surface, ...reason(b, true) });
      case "approvals/approve":
      case "approvals/deny":
        requireFlags("approvals", "secret_redaction");
        return request(link, target, "approval", { surface, ...reason(b) });
      case "audit/undo":
        requireFlags("audit", "undo", "secret_redaction");
        return request(link, target, "undone audit_id", { surface, ...reason(b) });
      case "leases/revoke":
        requireFlags("scoped_leases");
        return request(link, target, "lease", { surface, ...reason(b) });
    }
  }
  throw new TrustFailure(404, "not_found");
}

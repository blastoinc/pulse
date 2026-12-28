import {
  ask, bool, call, copy, either, errorStatus, mapOf, maybe, no, num, object, oneOf, pack, str, urlFacts, yes,
} from "./blasto-runtime.ts";
import { refuse } from "./failure.ts";
import { Auth } from "./auth.ts";
import type { Config, Env } from "./types.ts";
import { languageFromAcceptLanguage, type Language } from "./i18n/languages.ts";
import { render, translate } from "./i18n/catalog.ts";
import { billing } from "./ui.ts";
import { appSwitcher } from "./switcher.ts";
import { coreOrigin } from "./core-sso.ts";
import { cors } from "./local.ts";

type Settings = Config & Partial<Env>;
export type Manifest = {
  renewUrl?: string;
  instance_urls?: Record<string, string>;
  license_id: string; tenant_id: string;
  access: string; state: string;
  issuedAt: string; nextCheckInAt: string; expires_at: string | null;
  offlineGraceHours: number;
  entitlements: { products: string[] };
};
/** Signed times as milliseconds. The rules refuse a missing or invalid time. */
const times = (m: Partial<Manifest>) => pack({
  issued: Date.parse(m?.issuedAt!), due: Date.parse(m?.nextCheckInAt!), expiry: Date.parse(m?.expires_at!),
});

/** The license that Admin signed. Refuses a changed or foreign one. */
export async function verify(signed: string, env: Settings): Promise<Manifest> {
  const m = JSON.parse(await call("license.open", { signed, public_key: env.LICENSE_ED25519_PUBLIC_KEY }, str));
  ask("license.manifest", { m: pack(m), times: times(m), tenant: env.LICENSE_TENANT_ID }, yes);
  return m;
}

const config = object({ origin: str, ready: bool, grace: num });
const unavailable = object({
  page: no, status: errorStatus, headers: mapOf(str),
  body: object({ api_version: oneOf("1"), code: oneOf("LICENSE_UNAVAILABLE"), error: copy }),
});
const suspended = either(
  object({ page: yes, renew: str, headers: mapOf(str) }),
  object({ page: no, renew: str, headers: mapOf(str), body: object({
    api_version: oneOf("1"), code: oneOf("LICENSE_SUSPENDED"), status: oneOf("suspended_unpaid"), error: copy, renewUrl: str,
  }) }),
);
const denial = either(unavailable, suspended);
type Saved = { binding: string; signed: string };
const renewal = object({
  offline: bool, clear: bool, manifest: maybe(str),
  saved: maybe(object({ binding: str, signed: str })), terms: maybe(object({ status: num, grace: num })),
});
type Decision = true | { offline: boolean; manifest?: Manifest };

function renewalFacts(input: unknown) {
  if (typeof input !== "string") return null;
  try {
    const { protocol, hostname, username, password, href } = new URL(input);
    return pack({ protocol, hostname, credentials: !!(username || password), href });
  } catch { return null; }
}

const granted = either(object({ allowed: no, clear: bool, valid: bool }), object({ allowed: yes, due: num, next: num }));

export class License {
  manifest?: Manifest;
  private checking?: Promise<Decision>;
  private next = 0;
  expiresAt: string | null = null;
  private due = 0;
  get status() {
    return ask("license.status", { now: Date.now(), due: this.due }, oneOf("active", "grace"));
  }
  private env: Settings;
  private db: SyncKvStorage;

  constructor(env: Settings, db: SyncKvStorage) {
    this.env = env;
    this.db = db;
  }

  private facts() {
    const { env } = this;
    return {
      url: env.ADMIN_PUBLIC_URL, parsed: urlFacts(env.ADMIN_PUBLIC_URL),
      has_key: !!env.BLASTO_LICENSE_KEY, has_public_key: !!env.LICENSE_ED25519_PUBLIC_KEY,
      grace_hours: env.LICENSE_OFFLINE_GRACE_HOURS,
    };
  }

  private async check(): Promise<Decision> {
    const { env, db } = this;
    const key = "_pulse_license";
    const tenant = env.LICENSE_TENANT_ID;
    const { offline, clear, manifest, saved, terms } = await call("license.renew", {
      ...this.facts(), key: env.BLASTO_LICENSE_KEY, tenant, public_key: env.LICENSE_ED25519_PUBLIC_KEY,
      bound: !!env.ADMIN, cached: pack(db.get<Saved>(key)),
    }, renewal, { ADMIN: env.ADMIN });
    if (!manifest || !saved || !terms) {
      if (clear) db.delete(key);
      return { offline };
    }
    let m: Manifest;
    try {
      m = JSON.parse(manifest);
    } catch {
      if (clear) db.delete(key);
      return { offline };
    }
    const grant = ask("license.grant", {
      m: pack(m), times: times(m), tenant, ...terms, offline, now: Date.now(),
    }, granted);
    if (!grant.allowed) {
      if (grant.clear) db.delete(key);
      return { offline, manifest: grant.valid ? m : undefined };
    }
    if (!offline) db.put(key, saved);
    this.manifest = m;
    this.expiresAt = m.expires_at;
    this.due = grant.due;
    this.next = grant.next;
    return true;
  }

  private async decision(refresh: boolean): Promise<Decision> {
    try {
      // Without a verified manifest there is nothing to reuse, whatever the rule says.
      if (this.manifest && ask("license.fresh", {
        refresh, checking: !!this.checking, now: Date.now(), next: this.next,
      }, oneOf("fresh", "check")) === "fresh") return true;
    } catch { /* check again, which refuses when the rules cannot answer */ }
    this.next = 0;
    this.manifest = undefined;
    return this.checking ??= this.check().catch(() => ({ offline: false }))
      .finally(() => { this.checking = undefined; });
  }

  /** Whether the lock screen needs this request. Without a clear answer it stays locked. */
  private exempt(req: Request) {
    try {
      return ask("license.exempt", { method: req.method, path: new URL(req.url).pathname },
        oneOf("exempt", "licensed")) === "exempt";
    } catch {
      return false;
    }
  }

  private async denied(req: Request, { offline, manifest }: Exclude<Decision, true>) {
    let lang: Language = "en";
    try {
      const user = await Auth.lookup(this.db, req).catch(() => undefined);
      const preferred = user?.preferred_language;
      lang = preferred ?? languageFromAcceptLanguage(req.headers.get("Accept-Language")) ?? lang;
      const nonce = crypto.randomUUID();
      const answer = ask("license.denied", {
        offline, renew: renewalFacts(manifest?.renewUrl), origin: ask("license.config", this.facts(), config).origin,
        method: req.method, path: new URL(req.url).pathname, lang, nonce,
      }, denial);
      const init = { status: "status" in answer ? answer.status : 402, headers: answer.headers };
      if (!("body" in answer)) {
        const switcher = appSwitcher({ ...this.env, verifiedManifest: () => manifest }, user, !!coreOrigin(this.env), req.url);
        return new Response(billing(lang, answer.renew, nonce, preferred, !!user, switcher), init);
      }
      return Response.json(Object.fromEntries(
        Object.entries(answer.body).map(([key, item]) => [key, render(lang, item)])), init);
    } catch {
      // Without usable rules, refuse with fixed text.
      return Response.json({
        api_version: "1", code: "LICENSE_SUSPENDED", status: "suspended_unpaid",
        error: translate(lang, "billing.lock"), renewUrl: "https://admin.blasto.dev/billing",
      }, { status: 402, headers: { "Cache-Control": "no-store" } });
    }
  }

  async beforeCommit(req: Request) {
    const decision = await this.decision(true);
    if (decision !== true) return this.denied(req, decision);
  }

  async serve(req: Request, run: () => Promise<Response>) {
    let headers: Record<string, string> | undefined;
    try { headers = cors(req, this.env); } catch { return refuse(); }
    if (headers && req.method === "OPTIONS")
      return new Response(null, { status: 204, headers });
    const decision = await this.decision(req.method !== "GET");
    const response = decision === true || this.exempt(req) ? await run() : await this.denied(req, decision);
    if (headers) {
      for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
      response.headers.append("Vary", "Origin");
    }
    return response;
  }
}

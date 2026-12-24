import {
  ask, bool, copy, either, mapOf, no, num, object, oneOf, pack, str, urlFacts, yes,
} from "./blasto-runtime.ts";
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
  instance_urls?: Record<string, string>;
  license_id: string; tenant_id: string;
  access: string; state: string;
  issuedAt: string; nextCheckInAt: string; expires_at: string | null;
  offlineGraceHours: number;
  entitlements: { products: string[] };
};
const encoder = new TextEncoder();
function bytes(value: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw Error();
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const decoded = atob(base64);
  if (btoa(decoded).replace(/=+$/, "") !== base64) throw Error();
  return Uint8Array.from(decoded, c => c.charCodeAt(0));
}

/** Signed times as milliseconds. The rules refuse a missing or invalid time. */
const times = (m: Partial<Manifest>) => pack({
  issued: Date.parse(m.issuedAt!), due: Date.parse(m.nextCheckInAt!), expiry: Date.parse(m.expires_at!),
});

export async function verify(signed: string, env: Settings): Promise<Manifest> {
  const parts = signed.split(".");
  if (parts.length !== 2) throw Error();
  const key = await crypto.subtle.importKey("spki", bytes(env.LICENSE_ED25519_PUBLIC_KEY!),
    { name: "Ed25519" }, false, ["verify"]);
  if (!await crypto.subtle.verify("Ed25519", key, bytes(parts[1]), encoder.encode(parts[0])))
    throw Error();
  const m: Manifest = JSON.parse(new TextDecoder().decode(bytes(parts[0])));
  ask("license.manifest", { m: pack(m), times: times(m), tenant: env.LICENSE_TENANT_ID }, yes);
  return m;
}

const config = object({ origin: str, ready: bool, grace: num });
const denial = either(
  object({ page: yes, renew: str, headers: mapOf(str) }),
  object({ page: no, renew: str, headers: mapOf(str), body: object({
    api_version: oneOf("1"), code: oneOf("LICENSE_SUSPENDED"), status: oneOf("suspended_unpaid"), error: copy, renewUrl: str,
  }) }),
);
const granted = either(object({ allowed: no }), object({ allowed: yes, due: num, next: num }));

export class License {
  manifest?: Manifest;
  private checking?: Promise<boolean>;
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

  private config() {
    const { env } = this;
    return ask("license.config", {
      url: env.ADMIN_PUBLIC_URL, parsed: urlFacts(env.ADMIN_PUBLIC_URL),
      has_key: !!env.BLASTO_LICENSE_KEY, has_public_key: !!env.LICENSE_ED25519_PUBLIC_KEY,
      grace_hours: env.LICENSE_OFFLINE_GRACE_HOURS,
    }, config);
  }

  private async check() {
    const env = this.env;
    const key = "_pulse_license";
    const { origin, ready, grace } = this.config();
    if (!ready) return false;
    let res: Response | undefined;
    try {
      const url = origin + "/api/v1/licenses/checkin";
      const init: RequestInit = {
        // Workers reject redirect: "error" at this compatibility date.
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ license_key: env.BLASTO_LICENSE_KEY, tenant_id: env.LICENSE_TENANT_ID || undefined }),
      };
      // Same-account Workers must use a service binding to reach Admin.
      res = await (env.ADMIN ? env.ADMIN.fetch(url, init) : fetch(url, init));
    } catch { /* transport failure */ }

    // Bind cached grants to this installation without storing the license key.
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode(env.BLASTO_LICENSE_KEY));
    const binding = Array.from(new Uint8Array(digest)).join(".");
    const cached = this.db.get<{ binding: string; signed: string }>(key);
    const status = res?.status ?? 0;
    const { offline, allowed } = ask("license.checkin", {
      status, grace, binding, cached: pack({ binding: cached?.binding }),
    }, object({ offline: bool, allowed: bool }));
    if (!offline) this.db.delete(key);
    if (!allowed) return false;
    const signed = offline ? cached!.signed : (await res!.json() as { signed: string }).signed;
    const m = await verify(signed, env);
    const grant = ask("license.grant", {
      m: pack(m), times: times(m), tenant: env.LICENSE_TENANT_ID, status, offline, grace, now: Date.now(),
    }, granted);
    if (!grant.allowed) return false;
    if (!offline) this.db.put(key, { binding, signed });
    this.manifest = m;
    this.expiresAt = m.expires_at;
    this.due = grant.due;
    this.next = grant.next;
    return true;
  }

  private async allowed(refresh: boolean) {
    try {
      // Without a verified manifest there is nothing to reuse, whatever the rule says.
      if (this.manifest && ask("license.fresh", {
        refresh, checking: !!this.checking, now: Date.now(), next: this.next,
      }, oneOf("fresh", "check")) === "fresh") return true;
    } catch { /* check again, which refuses when the rules cannot answer */ }
    this.next = 0;
    this.manifest = undefined;
    return this.checking ??= this.check().catch(() => false)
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

  private async denied(req: Request) {
    let lang: Language = "en";
    try {
      const user = await Auth.lookup(this.db, req).catch(() => undefined);
      const preferred = user?.preferred_language;
      lang = preferred ?? languageFromAcceptLanguage(req.headers.get("Accept-Language")) ?? lang;
      const nonce = crypto.randomUUID();
      const answer = ask("license.denied", {
        origin: this.config().origin, method: req.method, path: new URL(req.url).pathname, lang, nonce,
      }, denial);
      const init = { status: 402, headers: answer.headers };
      if (!("body" in answer)) {
        const switcher = appSwitcher(this.env, undefined, !!coreOrigin(this.env), req.url);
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
    if (!await this.allowed(true)) return this.denied(req);
  }

  async serve(req: Request, run: () => Promise<Response>) {
    let headers: Record<string, string> | undefined;
    try { headers = cors(req, this.env); } catch { return this.denied(req); }
    if (headers && req.method === "OPTIONS")
      return new Response(null, { status: 204, headers });
    const response = await this.allowed(req.method !== "GET") || this.exempt(req)
      ? await run() : await this.denied(req);
    if (headers) {
      for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
      response.headers.append("Vary", "Origin");
    }
    return response;
  }
}

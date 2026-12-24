import { Auth } from "./auth.ts";
import type { Config, Env } from "./types.ts";
import { languageFromAcceptLanguage } from "./i18n/languages.ts";
import { translate } from "./i18n/catalog.ts";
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

function timestamp(value: string) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value) ||
      !Number.isFinite(Date.parse(value))) throw Error();
  return Date.parse(value);
}

export async function verify(signed: string, env: Settings): Promise<Manifest> {
  const parts = signed.split(".");
  if (parts.length !== 2) throw Error();
  const key = await crypto.subtle.importKey("spki", bytes(env.LICENSE_ED25519_PUBLIC_KEY!),
    { name: "Ed25519" }, false, ["verify"]);
  if (!await crypto.subtle.verify("Ed25519", key, bytes(parts[1]), encoder.encode(parts[0])))
    throw Error();
  const m: Manifest = JSON.parse(new TextDecoder().decode(bytes(parts[0])));
  const products = m.entitlements?.products;
  if (!m.license_id || !m.tenant_id || (env.LICENSE_TENANT_ID && m.tenant_id !== env.LICENSE_TENANT_ID) ||
      !Array.isArray(products) || !(products.includes("pulse") || products.includes("*")) ||
      !Number.isFinite(m.offlineGraceHours) || m.offlineGraceHours < 0) throw Error();
  timestamp(m.issuedAt);
  timestamp(m.nextCheckInAt);
  if (m.expires_at !== null) timestamp(m.expires_at);
  return m;
}

export class License {
  manifest?: Manifest;
  private checking?: Promise<boolean>;
  private next = 0;
  expiresAt: string | null = null;
  private due = 0;
  get status() { return Date.now() < this.due ? "active" : "grace"; }
  private env: Settings;
  private db: SyncKvStorage;
  private origin = "https://admin.blasto.dev";
  private configured = false;

  constructor(env: Settings, db: SyncKvStorage) {
    this.env = env;
    this.db = db;
    try {
      const url = new URL(env.ADMIN_PUBLIC_URL || this.origin);
      if (url.protocol === "https:") {
        this.origin = url.origin;
        this.configured = true;
      }
    } catch { /* fail closed */ }
  }

  private async check() {
    const env = this.env;
    const key = "_pulse_license";
    const grace = Number(env.LICENSE_OFFLINE_GRACE_HOURS ?? 72) * 3600000;
    if (!this.configured || !env.BLASTO_LICENSE_KEY || !env.LICENSE_ED25519_PUBLIC_KEY ||
        !Number.isFinite(grace) || grace < 0) return false;
    let res: Response | undefined;
    try {
      const url = this.origin + "/api/v1/licenses/checkin";
      const init: RequestInit = {
        // Workers reject redirect: "error" at this compatibility date.
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ license_key: env.BLASTO_LICENSE_KEY, tenant_id: env.LICENSE_TENANT_ID || undefined }),
      };
      // Same-account Workers must use a service binding to reach Admin.
      res = await (env.ADMIN ? env.ADMIN.fetch(url, init) : fetch(url, init));
      if (res.status >= 300 && res.status < 400) res = undefined;
    } catch { /* transport failure */ }
    const offline = !res || res.status >= 500;
    if (!offline) this.db.delete(key);
    if (res && !offline && res.status !== 200 && res.status !== 402) return false;

    // Bind cached grants to this installation without storing the license key.
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode(env.BLASTO_LICENSE_KEY));
    const binding = Array.from(new Uint8Array(digest)).join(".");
    let signed: string;
    if (!res || offline) {
      const cached = this.db.get<{ binding: string; signed: string }>(key);
      if (!grace || cached?.binding !== binding) return false;
      signed = cached.signed;
    } else {
      signed = (await res.json() as { signed: string }).signed;
    }
    const m = await verify(signed, env);
    const now = Date.now();
    const due = Date.parse(m.nextCheckInAt);
    const expiry = m.expires_at === null ? Infinity : Date.parse(m.expires_at);
    const signedGrace = m.offlineGraceHours * 3600000;
    const deadline = Math.min(expiry, due + (offline ? Math.min(grace, signedGrace) : signedGrace));
    if (res?.status === 402 || m.access !== "active" ||
        (m.state !== "active" && m.state !== "grace") ||
        Date.parse(m.issuedAt) > now || now >= deadline) return false;
    if (!offline) this.db.put(key, { binding, signed });
    this.manifest = m;
    this.expiresAt = m.expires_at;
    this.due = due;
    this.next = Math.min(deadline, now + (offline ? 30000 : 60000), now < due ? due : Infinity);
    return true;
  }

  private async allowed(refresh: boolean) {
    if (!refresh && !this.checking && Date.now() < this.next) return true;
    this.next = 0;
    this.manifest = undefined;
    return this.checking ??= this.check().catch(() => false)
      .finally(() => { this.checking = undefined; });
  }

  private async denied(req: Request) {
    const user = await Auth.lookup(this.db, req).catch(() => undefined);
    const preferred = user?.preferred_language;
    const lang = preferred ?? languageFromAcceptLanguage(req.headers.get("Accept-Language")) ?? "en";
    const renewUrl = this.origin + "/billing";
    const init = { status: 402, headers: { "Cache-Control": "no-store" } };
    if (req.method === "GET" && new URL(req.url).pathname === "/") {
      const nonce = crypto.randomUUID();
      return new Response(billing(lang, renewUrl, nonce, preferred, !!user,
        appSwitcher(this.env, undefined, !!coreOrigin(this.env), req.url)), {
        ...init, headers: {
          ...init.headers, "Content-Type": "text/html; charset=utf-8",
          "Content-Language": lang,
          "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'`,
        },
      });
    }
    return Response.json({
      api_version: "1", code: "LICENSE_SUSPENDED", status: "suspended_unpaid",
      error: translate(lang, "billing.lock"), renewUrl,
    }, init);
  }

  async beforeCommit(req: Request) {
    if (!await this.allowed(true)) return this.denied(req);
  }

  async serve(req: Request, run: () => Promise<Response>) {
    const headers = cors(req, this.env);
    if (headers && req.method === "OPTIONS")
      return new Response(null, { status: 204, headers });
    const path = new URL(req.url).pathname;
    // The lock screen still needs public icons and a working Sign out.
    const lockExempt =
      (req.method === "GET" && path.startsWith("/repo-icons/")) ||
      (req.method === "POST" && path === "/api/auth/logout");
    const response = (await this.allowed(req.method !== "GET")) || lockExempt
      ? await run() : await this.denied(req);
    if (headers) {
      for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
      response.headers.append("Vary", "Origin");
    }
    return response;
  }
}

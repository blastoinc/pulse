import { Auth } from "./auth.ts";
import type { Config, Env } from "./types.ts";
import { languageFromAcceptLanguage } from "./i18n/languages.ts";
import { translate } from "./i18n/catalog.ts";
import { billing } from "./ui.ts";
import { cors } from "./local.ts";

type Settings = Config & Partial<Env>;
type Signed = { payload: string; signature: string };
type Manifest = {
  id: string; service: string; status: string;
  issuedAt: number; expiresAt: number;
};
const bytes = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

export async function verify(signed: Signed, env: Settings): Promise<Manifest> {
  const key = await crypto.subtle.importKey("raw", bytes(env.LICENSE_ED25519_PUBLIC_KEY!),
    { name: "Ed25519" }, false, ["verify"]);
  const data = bytes(signed.payload);
  if (!await crypto.subtle.verify("Ed25519", key, bytes(signed.signature), data))
    throw Error();
  const m: Manifest = JSON.parse(new TextDecoder().decode(data));
  if (!env.LICENSE_ID || m.id !== env.LICENSE_ID || m.service !== "blasto-pulse" ||
      !Number.isFinite(new Date(m.expiresAt).getTime()) || !Number.isSafeInteger(m.issuedAt) || !Number.isSafeInteger(m.expiresAt) ||
      m.issuedAt > Date.now() + 30000) throw Error();
  return m;
}

export class License {
  private checking?: Promise<boolean>;
  private next = 0;
  expiresAt = 0;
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
    if (!this.configured || !env.LICENSE_ID || !env.LICENSE_ED25519_PUBLIC_KEY ||
        !Number.isFinite(grace) || grace < 0) return false;
    let res: Response | undefined;
    try {
      res = await fetch(this.origin + "/api/v1/licenses/check-in", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: env.LICENSE_ID, service: "blasto-pulse" }),
      });
    } catch { /* transport failure */ }
    if (!res || res.status >= 500) {
      if (!grace) return false;
      const m = await verify(this.db.get<Signed>(key)!, env);
      this.expiresAt = m.expiresAt;
      this.next = Math.min(Date.now() + 30000, m.expiresAt, m.issuedAt + grace);
      if (m.status !== "active") this.next = 0;
      return Date.now() < this.next;
    }
    // Invalidate prior authorization before processing any definitive answer.
    this.db.delete(key);
    if (!res.ok) return false;
    const signed = await res.json() as Signed;
    const m = await verify(signed, env);
    this.expiresAt = m.expiresAt;
    if (m.status !== "active" || m.expiresAt <= Date.now() ||
        m.issuedAt < Date.now() - 60000) return false;
    this.db.put(key, { payload: signed.payload, signature: signed.signature });
    this.next = Math.min(m.expiresAt, Date.now() + 60000, m.issuedAt + grace);
    return true;
  }

  private async allowed(refresh: boolean) {
    if (!refresh && !this.checking && Date.now() < this.next) return true;
    this.next = 0;
    return this.checking ??= this.check().catch(() => false)
      .finally(() => { this.checking = undefined; });
  }

  private async denied(req: Request) {
    const preferred = (await Auth.lookup(this.db, req).catch(() => undefined))?.preferred_language;
    const lang = preferred ?? languageFromAcceptLanguage(req.headers.get("Accept-Language")) ?? "en";
    const renewUrl = this.origin + "/billing";
    const init = { status: 402, headers: { "Cache-Control": "no-store" } };
    if (req.method === "GET" && new URL(req.url).pathname === "/") {
      const nonce = crypto.randomUUID();
      return new Response(billing(lang, renewUrl, nonce, preferred), {
        ...init, headers: {
          ...init.headers, "Content-Type": "text/html; charset=utf-8",
          "Content-Language": lang,
          "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; frame-ancestors 'none'`,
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
    const response = await this.allowed(req.method !== "GET")
      ? await run() : await this.denied(req);
    if (headers) {
      for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
      response.headers.append("Vary", "Origin");
    }
    return response;
  }
}

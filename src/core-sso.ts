// Blasto Core as the OpenID Connect provider. Matches cloudflare/src/idp.ts in blastoinc/core.
// The rules are in blasto/sso.blasto. This module does the requests, cryptography and storage.
import {
  ask, bool, either, errorStatus, flags, list, mapOf, maybe, nullable, num, object, oneOf, pack, str, yes, type Answer,
} from "./blasto-runtime.ts";
import { passwordSize } from "./auth.ts";
import { endpoint } from "./core_client.ts";
import { publicOrigin, sessionCookie } from "./local.ts";
import {
  account,
  digest,
  Failure,
  id,
  type Body,
  type Config,
  type Session,
  type User,
  type Workspace,
} from "./types.ts";

export const STATE_COOKIE = "blasto_sso_state";
export const SKIP_COOKIE = "blasto_sso_skip";
const DAY_SECONDS = 86400;

const access = object({
  sub: str, sid: str, email: str, permissions: list(str), product_scopes: maybe(list(str)),
  tenant_id: maybe(str), app_role: str, exp: num,
});
type Access = Answer<typeof access>;
const session = object({
  email: str, expires: num, revision: num, core_sid: str, checked_at: num, permissions: list(str),
  product_scopes: maybe(list(str)), tenant_id: maybe(str), app_role: str,
});

const revokedKey = (sid: string) => "revoked_sid:" + sid;
const failed = () => new Failure(400, "ssoFailed");

/** The configured Core origin, or an empty string in standalone mode. */
export const coreOrigin = (env: Config) => endpoint(env.CORE_SSO_URL?.trim());

// Encoding

const base64url = (data: Uint8Array) =>
  btoa(String.fromCharCode(...data)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const decode = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const parse = (part: string) => JSON.parse(new TextDecoder().decode(decode(part)));
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

// Core requests

interface Step { token?: string; code?: string; verifier?: string; origin?: string; username?: string; mfa_code?: string }
async function call(env: Config, step: string, facts: Step = {}, password?: string) {
  const { path, fields } = ask("sso.fields", { step, client: env.CORE_SSO_CLIENT_ID, ...facts },
    object({ path: str, fields: maybe(mapOf(str)) }));
  const url = coreOrigin(env) + path;
  const secret = env.CORE_SSO_CLIENT_SECRET;
  const init: RequestInit = {
    method: fields ? "POST" : "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
    body: fields && new URLSearchParams({
      ...fields, ...(password ? { password } : {}), ...(secret ? { client_secret: secret } : {}),
    }),
  };
  try {
    const response = env.CORE ? await env.CORE.fetch(new Request(url, init)) : await fetch(url, init);
    const body: unknown = await response.json();
    if (pack(body)) return { status: response.status, body: body as Body };
  } catch { /* unreachable */ }
  throw new Failure(503, "ssoUnavailable");
}

/** What a Core session or access token may do in Pulse now, or null without access. */
async function introspect(env: Config, token: string) {
  const { status, body } = await call(env, "introspect", { token });
  // Lowercase here because Blasto changes only ASCII letters.
  if (typeof body.email === "string") body.email = body.email.toLowerCase();
  return ask("sso.access", { status, body: pack(body) }, nullable(access));
}

let jwks: { origin: string; expires: number; keys: unknown[] } | undefined;
async function signingKey(env: Config, kid: unknown) {
  const origin = coreOrigin(env);
  const find = () => {
    if (jwks?.origin !== origin || jwks.expires <= Date.now()) return;
    const index = ask("sso.key", {
      kid, keys: jwks.keys.map(key => { const { kid, kty } = Object(key); return pack({ kid, kty }); }),
    }, num);
    return jwks.keys[index];
  };
  if (!find()) {
    const { status, body } = await call(env, "keys");
    ask("sso.exchange", { status: status === 200 && Array.isArray(body.keys) ? 200 : 503 }, yes);
    jwks = { origin, expires: Date.now() + 300000, keys: body.keys as unknown[] };
  }
  const key = find();
  if (!key) throw failed();
  return key as JsonWebKey;
}

/** The claims of a current token that Core signed for this client. */
async function verify(env: Config, token: string, typ: string) {
  try {
    const parts = token.split(".");
    const header = parse(parts[0]), claims = parse(parts[1]);
    ask("sso.claims", {
      header: pack(header), claims: pack(claims), parts: parts.length, typ,
      issuer: coreOrigin(env), client: env.CORE_SSO_CLIENT_ID, now: Date.now(),
    }, yes);
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const key = await crypto.subtle.importKey(
      "jwk", await signingKey(env, header.kid), algorithm, false, ["verify"]);
    if (!await crypto.subtle.verify(algorithm, key, decode(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1]))) throw failed();
    return claims as Body;
  } catch (error) {
    throw error instanceof Failure && error.status === 503 ? error : failed();
  }
}

// Accounts and sessions. Every storage update below is synchronous after the last await.

const change = object({
  user: account, changed: bool, owner: bool, moved_from: maybe(str),
  workspace: maybe(object({ id: str, owner_id: str, created_at: num })),
});
/** Create or update the Pulse account of a Core user. */
function syncUser(db: SyncKvStorage, access: Access): User {
  const holder = db.get<User>("user:" + access.email);
  const linked = holder?.core_sub === access.sub ? holder
    : [...db.list<User>({ prefix: "user:" })].find(([, u]) => u.core_sub === access.sub)?.[1];
  const plan = ask("sso.account", {
    access: pack(access), holder: pack(holder), linked: pack(linked), owner: db.get("owner"),
    id: id(), salt: id(), workspace_id: id(), now: Date.now(),
  }, change);
  const user: User = plan.user, old = plan.moved_from;
  if (old) {
    db.delete("user:" + old);
    for (const [key, share] of [...db.list<{ email: string }>({ prefix: "share:" })]) {
      if (share.email !== old) continue;
      db.delete(key);
      db.put(key.slice(0, -old.length) + user.email, { ...share, email: user.email });
    }
  }
  if (plan.workspace) db.put<Workspace>("workspace:" + user.workspace_id, plan.workspace);
  if (plan.changed) db.put("user:" + user.email, user);
  if (plan.owner) db.put("owner", user.id);
  return user;
}

function saveSession(db: SyncKvStorage, key: string, access: Access | null, expires: number) {
  // Core may have ended the session while it was being checked.
  ask("sso.open", { access: !!access, revoked: !!access && !!db.get(revokedKey(access.sid)) }, yes);
  const now = Date.now();
  const ends = [
    ...[...db.list<Session>({ prefix: "session:" })].map(([key, session]) => [key, session.expires] as const),
    ...db.list<number>({ prefix: "revoked_sid:" }),
  ];
  for (let i = 0; i < ends.length; i += 1000) {
    const batch = ends.slice(i, i + 1000);
    const expired = ask("sso.expired", { now, times: batch.map(([, end]) => end) }, flags(batch.length));
    batch.forEach(([key], n) => { if (expired[n]) db.delete(key); });
  }
  const user = syncUser(db, access!);
  db.put<Session>(key, ask("sso.session", {
    access: pack(access), email: user.email, revision: user.revision, expires, now,
  }, session));
  return user;
}

/** Start a Pulse session for a live Core session. */
async function openSession(db: SyncKvStorage, env: Config, sid: string) {
  const token = id() + id(), key = "session:" + (await digest(token));
  const access = await introspect(env, sid);
  return { token, user: saveSession(db, key, access, Date.now() + DAY_SECONDS * 1000) };
}

// Views load several parts side by side. Requests for one session that wait for Core at the same time share its answer.
const checks = new WeakMap<SyncKvStorage, Map<string, Promise<Access | null>>>();
function checkOnce(db: SyncKvStorage, env: Config, sid: string) {
  let open = checks.get(db);
  if (!open) checks.set(db, open = new Map());
  let check = open.get(sid);
  if (!check) {
    check = introspect(env, sid).finally(() => open.delete(sid));
    open.set(sid, check);
  }
  return check;
}

/** Check a stored session with Core at most every 15 seconds. An outage throws and keeps it. */
export async function validateSession(db: SyncKvStorage, key: string, env: Config) {
  const state = (facts: object = {}) => {
    const stored = db.get<Session>(key);
    return ask("sso.state", {
      session: pack(stored), now: Date.now(), ...facts,
      revoked: !!stored?.core_sid && !!db.get(revokedKey(stored.core_sid)),
    }, oneOf("drop", "keep", "check", "renew"));
  };
  let next = state();
  let access: Access | null = null;
  if (next === "check") {
    access = await checkOnce(db, env, db.get<Session>(key)!.core_sid!);
    next = state({ answered: true, sid: access?.sid });
  }
  if (next === "keep") return true;
  if (next !== "renew" || !access) {
    db.delete(key);
    return false;
  }
  const user = syncUser(db, access);
  db.put<Session>(key, ask("sso.session", {
    access: pack(access), email: user.email, now: Date.now(), session: pack(db.get<Session>(key)),
  }, session));
  return true;
}

/** Accept a Core access token issued to a Pulse client and keep its result as a session. */
export async function acceptBearer(db: SyncKvStorage, key: string, token: string, env: Config) {
  const parts = token.split(".");
  let claims: unknown;
  try { claims = parse(parts[1]); } catch { /* not a token from Core */ }
  // Tokens for other apps must not work here. Core verifies the signature.
  if (!ask("sso.audience", { parts: parts.length, claims: pack(claims) }, bool)) return false;
  const access = await introspect(env, token);
  const until = ask("sso.bearer", {
    access: pack(access), now: Date.now(), revoked: !!access && !!db.get(revokedKey(access.sid)),
  }, nullable(num));
  if (until === null) return false;
  saveSession(db, key, access, until);
  return true;
}

// Endpoints

/** The cookie that pauses silent checks after one finds the visitor signed out, or clears that pause. */
export function silentWait(req: Request, env: Config, outcome: "signed_out" | "signed_in") {
  const { value, age } = ask("sso.wait", { outcome }, object({ value: oneOf("", "1"), age: num }));
  return sessionCookie(req, env, SKIP_COOKIE, value, age, true);
}

export async function startLogin(req: Request, env: Config, silent = false) {
  const state = random(), nonce = random(), verifier = random();
  const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const prompt = silent ? "none" : new URL(req.url).searchParams.get("prompt") ?? "";
  const { path, fields, silent: quiet } = ask("sso.authorize", {
    client: env.CORE_SSO_CLIENT_ID, origin: publicOrigin(req), state, nonce, prompt,
    challenge: base64url(new Uint8Array(challenge)),
  }, object({ path: str, fields: mapOf(str), silent: bool }));
  const headers = new Headers({
    Location: coreOrigin(env) + path + "?" + new URLSearchParams(fields),
    "Cache-Control": "no-store",
  });
  headers.append("Set-Cookie", sessionCookie(req, env, STATE_COOKIE,
    [state, nonce, verifier, ...(quiet ? ["none"] : [])].join("."), 300, true));
  return new Response(null, { status: 302, headers });
}

export async function handleCallback(req: Request, db: SyncKvStorage, env: Config) {
  const query = new URL(req.url).searchParams, code = query.get("code");
  const plan = ask("sso.callback", {
    code, error: query.get("error"), state: query.get("state"), cookie: req.headers.get("cookie"),
  }, either(
    object({ step: oneOf("quiet"), silent: bool }),
    either(
      object({ step: oneOf("refuse"), silent: bool, status: errorStatus, error: str }),
      object({ step: oneOf("exchange"), silent: bool, nonce: str, verifier: str }),
    ),
  ));
  if (plan.step === "quiet") {
    const headers = new Headers({ Location: "/", "Cache-Control": "no-store" });
    headers.append("Set-Cookie", sessionCookie(req, env, STATE_COOKIE, "", 0, true));
    // Core has answered, so the next page shows the sign-in card instead of asking again.
    headers.append("Set-Cookie", silentWait(req, env, "signed_out"));
    return new Response(null, { status: 302, headers });
  }
  if (plan.step === "refuse") throw new Failure(plan.status, plan.error);
  const { status, body } = await call(env, "code", { code: code!, verifier: plan.verifier!, origin: publicOrigin(req) });
  ask("sso.exchange", { status }, yes);
  const claims = await verify(env, String(body.id_token), "JWT");
  const { token } = await openSession(db, env, ask("sso.identity", { claims: pack(claims), nonce: plan.nonce }, str));
  const headers = new Headers({ Location: "/", "Cache-Control": "no-store" });
  headers.append("Set-Cookie", sessionCookie(req, env, "pulse", token, DAY_SECONDS, true));
  headers.append("Set-Cookie", sessionCookie(req, env, STATE_COOKIE, "", 0, true));
  headers.append("Set-Cookie", silentWait(req, env, "signed_in"));
  return new Response(null, { status: 302, headers });
}

/** Email and password sign-in for older mobile and desktop clients. Core checks the password. */
export async function passwordLogin(db: SyncKvStorage, env: Config, b: Body) {
  const { email, username, mfa_code } = b;
  const plan = ask("sso.password", { password_size: passwordSize(b), b: pack({ email, username, mfa_code }) },
    object({ username: str, mfa_code: maybe(str) }));
  const { status, body } = await call(env, "password", plan, b.password as string);
  const { error, sid } = body;
  return openSession(db, env, ask("sso.signin", { status, body: pack({ error, sid }) }, str));
}

export async function handleBackchannelLogout(req: Request, db: SyncKvStorage, env: Config) {
  const raw = await req.text();
  ask("route.body", { length: raw.length, valid: true }, yes);
  const claims = await verify(env, new URLSearchParams(raw).get("logout_token") ?? "", "logout+jwt");
  const sid = ask("sso.event", { claims: pack(claims) }, str);
  // Pulse sessions last a day at most, so the marker outlives them.
  db.put(revokedKey(sid), ask("sso.marker", { now: Date.now() }, num));
  return { ok: true };
}

/** End the Pulse session and its Core session. The browser then opens logout_url to end the Core cookie. */
export async function revokeAndLogout(db: SyncKvStorage, key: string, env: Config, req: Request) {
  const sid = key ? db.get<Session>(key)?.core_sid : undefined;
  if (key) db.delete(key);
  if (sid) {
    db.put(revokedKey(sid), ask("sso.marker", { now: Date.now() }, num));
    await call(env, "revoke", { token: sid }).catch(() => console.error("Core session revocation failed"));
  }
  return {
    ok: true,
    logout_url: ask("sso.logout", { core: coreOrigin(env), origin: publicOrigin(req) }, str),
  };
}

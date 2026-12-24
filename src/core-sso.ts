// Blasto Core as the OpenID Connect provider. Matches cloudflare/src/idp.ts in blastoinc/core.
import { endpoint } from "./core_client.ts";
import { local, publicOrigin } from "./local.ts";
import {
  digest,
  Failure,
  id,
  record,
  required,
  type Body,
  type Config,
  type Session,
  type User,
  type Workspace,
} from "./types.ts";

export const LOGIN_PATH = "/api/auth/sso/login";
export const STATE_COOKIE = "blasto_sso_state";
const CALLBACK_PATH = "/api/auth/sso/callback";
const LOGOUT_EVENT = "http://schemas.openid.net/event/backchannel-logout";
const SCOPE = "openid profile email";
const APP = "pulse";
const DAY = 86400000;
const CHECK_MS = 15000;

interface Access {
  sub: string;
  sid: string;
  email: string;
  permissions: string[];
  product_scopes?: string[];
  tenant_id?: string;
  app_role: string;
  exp: number;
}

const failed = () => new Failure(400, "ssoFailed");
const refused = () => new Failure(403, "ssoDenied");
const unavailable = () => new Failure(503, "ssoUnavailable");
const revokedKey = (sid: string) => "revoked_sid:" + sid;

/** The configured Core origin, or an empty string in standalone mode. */
export const coreOrigin = (env: Config) => endpoint(env.CORE_SSO_URL?.trim());
const clientId = (env: Config) => env.CORE_SSO_CLIENT_ID?.trim() || "pulse";

// Lax lets the browser send these cookies after the redirect back from Core.
export function setCookie(req: Request, env: Config, name: string, value: string, age: number) {
  return name + "=" + value + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + age +
    (local(req, env) && req.url.startsWith("http:") ? "" : "; Secure");
}

// Encoding

const base64url = (data: Uint8Array) =>
  btoa(String.fromCharCode(...data)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const decode = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const parse = (part: string) => record(JSON.parse(new TextDecoder().decode(decode(part))));
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

// Core requests

async function call(env: Config, path: string, fields?: Record<string, string>) {
  const url = coreOrigin(env) + path;
  const secret = env.CORE_SSO_CLIENT_SECRET;
  const init: RequestInit = {
    method: fields ? "POST" : "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
    body: fields && new URLSearchParams({
      ...fields, client_id: clientId(env), ...(secret ? { client_secret: secret } : {}),
    }),
  };
  try {
    const response = env.CORE ? await env.CORE.fetch(new Request(url, init)) : await fetch(url, init);
    return { status: response.status, body: record(await response.json()) };
  } catch {
    throw unavailable();
  }
}

/** What a Core session or access token may do in Pulse now, or undefined without access. */
async function introspect(env: Config, token: string): Promise<Access | undefined> {
  const { status, body } = await call(env, "/introspect", { token, app: APP });
  if (status !== 200) throw unavailable();
  if (body.active !== true) return;
  const { sub, sid } = body;
  if (typeof sub !== "string" || !sub || typeof sid !== "string" || !sid) throw unavailable();
  const permissions = Array.isArray(body.permissions)
    ? body.permissions.filter((p): p is string => typeof p === "string") : [];
  const app_role = typeof body.app_role === "string" ? body.app_role : "none";
  if (body.core_role !== "owner" && app_role === "none" &&
      !permissions.some((p) => p.startsWith("pulse:"))) return;
  return {
    sub, sid, permissions, app_role,
    tenant_id: typeof body.tenant_id === "string" ? body.tenant_id : undefined,
    product_scopes: body.product_scopes == null ? undefined :
      Array.isArray(body.product_scopes) ? body.product_scopes.filter((p): p is string => typeof p === "string") : [],
    // Core accounts can have a username only. Pulse needs an address as the account key.
    email: (typeof body.email === "string" && body.email.trim() || sub + "@core.invalid").toLowerCase(),
    exp: Number(body.exp) || 0,
  };
}

let jwks: { origin: string; expires: number; keys: Body[] } | undefined;
async function signingKey(env: Config, kid: unknown) {
  const origin = coreOrigin(env);
  const find = () => jwks?.origin === origin && jwks.expires > Date.now()
    ? jwks.keys.find((key) => key.kid === kid && key.kty === "RSA") : undefined;
  if (!find()) {
    const { status, body } = await call(env, "/.well-known/jwks.json");
    if (status !== 200 || !Array.isArray(body.keys)) throw unavailable();
    jwks = { origin, expires: Date.now() + 300000, keys: body.keys };
  }
  const key = find();
  if (!key) throw failed();
  return key as unknown as JsonWebKey;
}

/** The claims of a current token that Core signed for this client. */
async function verify(env: Config, token: string, typ: string) {
  try {
    const parts = token.split(".");
    const header = parse(parts[0]), claims = parse(parts[1]);
    const now = Date.now() / 1000;
    if (parts.length !== 3 || header.alg !== "RS256" || header.typ !== typ || "crit" in header ||
        claims.iss !== coreOrigin(env) || claims.aud !== clientId(env) ||
        !(Number(claims.exp) > now) || !(Number(claims.iat) <= now + 60)) throw failed();
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const key = await crypto.subtle.importKey(
      "jwk", await signingKey(env, header.kid), algorithm, false, ["verify"]);
    if (!await crypto.subtle.verify(algorithm, key, decode(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1]))) throw failed();
    return claims;
  } catch (error) {
    throw error instanceof Failure && error.status === 503 ? error : failed();
  }
}

// Accounts and sessions. Every storage update below is synchronous after the last await.

/** admin maps to owner, analyst to member and viewer to viewer, including custom grants and denials. */
function roleFor(permissions: string[]): User["role"] {
  if (permissions.includes("pulse:admin")) return "owner";
  return permissions.includes("pulse:research") || permissions.includes("pulse:manage")
    ? "member" : "viewer";
}

/** Create or update the Pulse account of a Core user. */
function syncUser(db: SyncKvStorage, access: Access): User {
  const { sub, email } = access;
  const holder = db.get<User>("user:" + email);
  const linked = holder?.core_sub === sub ? holder
    : [...db.list<User>({ prefix: "user:" })].find(([, u]) => u.core_sub === sub)?.[1];
  // An address linked to one Core account never moves to another.
  if (!linked && holder?.core_sub) throw new Failure(409, "ssoConflict");
  const role = roleFor(access.permissions);
  const current = linked ?? holder;
  let user: User;
  if (current) {
    user = { ...current, core_sub: sub, role, email: holder ? current.email : email };
    if (user.email !== current.email) {
      db.delete("user:" + current.email);
      for (const [key, share] of [...db.list<{ email: string }>({ prefix: "share:" })]) {
        if (share.email !== current.email) continue;
        db.delete(key);
        db.put(key.slice(0, -current.email.length) + email, { ...share, email });
      }
    }
  } else {
    // The empty hash never matches a password.
    user = { id: id(), email, salt: id(), hash: "", revision: 0, workspace_id: id(), role, core_sub: sub };
    db.put<Workspace>("workspace:" + user.workspace_id, {
      id: user.workspace_id, owner_id: user.id, created_at: Date.now(),
    });
  }
  if (JSON.stringify(user) !== JSON.stringify(current)) db.put("user:" + user.email, user);
  if (role === "owner" && !db.get("owner")) db.put("owner", user.id);
  return user;
}

const grant = ({ sid, permissions, app_role, product_scopes, tenant_id }: Access) =>
  ({ core_sid: sid, checked_at: Date.now(), permissions, app_role, product_scopes, tenant_id });

function saveSession(db: SyncKvStorage, key: string, access: Access, expires: number) {
  // Core may have ended the session while it was being checked.
  if (db.get(revokedKey(access.sid))) throw refused();
  const now = Date.now();
  for (const [old, session] of [...db.list<Session>({ prefix: "session:" })])
    if (session.expires <= now) db.delete(old);
  for (const [old, until] of [...db.list<number>({ prefix: "revoked_sid:" })])
    if (until <= now) db.delete(old);
  const user = syncUser(db, access);
  db.put<Session>(key, { email: user.email, revision: user.revision, expires, ...grant(access) });
  return user;
}

/** Start a Pulse session for a live Core session. */
async function openSession(db: SyncKvStorage, env: Config, sid: string) {
  const token = id() + id(), key = "session:" + (await digest(token));
  const access = await introspect(env, sid);
  if (!access) throw refused();
  return { token, user: saveSession(db, key, access, Date.now() + DAY) };
}

/** Check a stored session with Core at most every 15 seconds. An outage throws and keeps it. */
export async function validateSession(db: SyncKvStorage, key: string, env: Config) {
  const session = db.get<Session>(key);
  const sid = session?.core_sid;
  if (!session || !sid || session.expires <= Date.now() || db.get(revokedKey(sid))) {
    db.delete(key);
    return false;
  }
  if (Date.now() - (session.checked_at ?? 0) < CHECK_MS) return true;
  const access = await introspect(env, sid);
  // The user may have signed out while Core answered.
  if (!access || !db.get(key) || db.get(revokedKey(sid))) {
    db.delete(key);
    return false;
  }
  const user = syncUser(db, access);
  db.put<Session>(key, { ...session, ...grant(access), email: user.email });
  return true;
}

/** Accept a Core access token issued to a Pulse client and keep its result as a session. */
export async function acceptBearer(db: SyncKvStorage, key: string, token: string, env: Config) {
  let app: unknown;
  try {
    const parts = token.split(".");
    if (parts.length === 3) app = parse(parts[1]).app;
  } catch { /* not a token from Core */ }
  // Tokens for other apps must not work here. Core verifies the signature.
  if (app !== APP) return false;
  const access = await introspect(env, token);
  if (!access || access.exp * 1000 <= Date.now() || db.get(revokedKey(access.sid))) return false;
  saveSession(db, key, access, access.exp * 1000);
  return true;
}

// Endpoints

export async function startLogin(req: Request, env: Config) {
  const state = random(), nonce = random(), verifier = random();
  const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const query = new URLSearchParams({
    response_type: "code", client_id: clientId(env), redirect_uri: publicOrigin(req) + CALLBACK_PATH,
    scope: SCOPE, state, nonce,
    code_challenge: base64url(new Uint8Array(challenge)), code_challenge_method: "S256",
  });
  return new Response(null, { status: 302, headers: {
    Location: coreOrigin(env) + "/authorize?" + query,
    "Cache-Control": "no-store",
    "Set-Cookie": setCookie(req, env, STATE_COOKIE, [state, nonce, verifier].join("."), 300),
  } });
}

export async function handleCallback(req: Request, db: SyncKvStorage, env: Config) {
  const query = new URL(req.url).searchParams, code = query.get("code");
  const saved = req.headers.get("cookie")?.match(/(?:^|;\s*)blasto_sso_state=([^;]+)/)?.[1];
  const [state, nonce, code_verifier] = saved?.split(".") ?? [];
  if (!code || !state || !nonce || !code_verifier || query.get("state") !== state) throw failed();
  const { status, body } = await call(env, "/token", {
    grant_type: "authorization_code", code, code_verifier, redirect_uri: publicOrigin(req) + CALLBACK_PATH,
  });
  if (status === 400) throw failed();
  if (status !== 200) throw unavailable();
  const claims = await verify(env, String(body.id_token), "JWT");
  if (claims.token_use !== "id" || claims.nonce !== nonce || typeof claims.sid !== "string") throw failed();
  const { token } = await openSession(db, env, claims.sid);
  const headers = new Headers({ Location: "/", "Cache-Control": "no-store" });
  headers.append("Set-Cookie", setCookie(req, env, "pulse", token, DAY / 1000));
  headers.append("Set-Cookie", setCookie(req, env, STATE_COOKIE, "", 0));
  return new Response(null, { status: 302, headers });
}

/** Email and password sign-in for older mobile and desktop clients. Core checks the password. */
export async function passwordLogin(db: SyncKvStorage, env: Config, b: Body) {
  const username = required(b.email ?? b.username), { password } = b;
  if (typeof password !== "string" || !password || password.length > 1024)
    throw new Failure(401, "Invalid credentials");
  const { status, body } = await call(env, "/token", {
    grant_type: "password", username, password, scope: SCOPE,
    ...(b.mfa_code === undefined ? {} : { mfa_code: required(b.mfa_code) }),
  });
  if (body.error === "invalid_grant") throw new Failure(401, "Invalid credentials");
  if (body.error === "access_denied") throw refused();
  if (body.error === "mfa_required") throw new Failure(403, "ssoMfa");
  if (status !== 200 || typeof body.sid !== "string") throw unavailable();
  return openSession(db, env, body.sid);
}

export async function handleBackchannelLogout(req: Request, db: SyncKvStorage, env: Config) {
  const raw = await req.text();
  if (raw.length > 64000) throw new Failure(413, "Request too large");
  const claims = await verify(env, new URLSearchParams(raw).get("logout_token") ?? "", "logout+jwt");
  const events = claims.events as Body | undefined;
  if (!events?.[LOGOUT_EVENT] || "nonce" in claims || typeof claims.sid !== "string" || !claims.sid)
    throw failed();
  // Pulse sessions last a day at most, so the marker outlives them.
  db.put(revokedKey(claims.sid), Date.now() + DAY);
  return { ok: true };
}

/** End the Pulse session and its Core session. The browser then opens logout_url to end the Core cookie. */
export async function revokeAndLogout(db: SyncKvStorage, key: string, env: Config, origin: string) {
  const sid = key ? db.get<Session>(key)?.core_sid : undefined;
  if (key) db.delete(key);
  if (sid) {
    db.put(revokedKey(sid), Date.now() + DAY);
    await call(env, "/revoke", { token: sid }).catch(() => console.error("Core session revocation failed"));
  }
  return {
    ok: true,
    logout_url: coreOrigin(env) + "/logout?post_logout_redirect_uri=" + encodeURIComponent(origin + "/"),
  };
}

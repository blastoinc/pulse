// Blasto Core as the OpenID Connect provider. Matches cloudflare/src/idp.ts in blastoinc/core.
// The rules, the requests to Core and the token checks are in blasto/sso.blasto. This module does cookies and storage.
import {
  ask, bool, call, either, errorStatus, flags, list, maybe, nullable, num, object, oneOf, pack, str, yes, type Answer, type Shape,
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

const accessShape = object({
  sub: str, sid: str, email: str, permissions: list(str), product_scopes: maybe(list(str)),
  tenant_id: maybe(str), app_role: str, exp: num,
});
type Access = Answer<typeof accessShape>;
const session = object({
  email: str, expires: num, revision: num, core_sid: str, checked_at: num, permissions: list(str),
  product_scopes: maybe(list(str)), tenant_id: maybe(str), app_role: str,
});

const revokedKey = (sid: string) => "revoked_sid:" + sid;

/** The configured Core origin, or an empty string in standalone mode. */
export const coreOrigin = (env: Config) => endpoint(env.CORE_SSO_URL?.trim());

// Core requests

const lowercase = (access: Access | null) =>
  // Lowercase here because Blasto changes only ASCII letters.
  access && { ...access, email: access.email.toLowerCase() };
let jwks: { origin: string; expires: number; keys: string } | undefined;

/** Ask a rule that contacts Core. The rules send the client secret only to Core and never return it. */
async function core<T>(env: Config, op: string, facts: object, shape: Shape<T>) {
  const origin = coreOrigin(env), now = Date.now();
  return call(op, {
    ...facts, core: origin, now, client: env.CORE_SSO_CLIENT_ID, secret: env.CORE_SSO_CLIENT_SECRET, bound: !!env.CORE,
    keys: jwks?.origin === origin && jwks.expires > now ? jwks.keys : undefined,
  }, shape, { CORE: env.CORE });
}
/** Keep Core's signing keys for 5 minutes. */
function keep(env: Config, keys?: string) {
  if (keys) jwks = { origin: coreOrigin(env), expires: Date.now() + 300000, keys };
}

/** What a Core session or access token may do in Pulse now, or null without access. */
const introspect = async (env: Config, token: string) =>
  lowercase(await core(env, "sso.introspect", { token }, nullable(accessShape)));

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
async function openSession(db: SyncKvStorage, access: Access | null) {
  const token = id() + id(), key = "session:" + (await digest(token));
  return { token, user: saveSession(db, key, lowercase(access), Date.now() + DAY_SECONDS * 1000) };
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
  const access = lowercase(await core(env, "sso.token", { token }, nullable(accessShape)));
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
  const prompt = silent ? "none" : new URL(req.url).searchParams.get("prompt") ?? "";
  const { location, saved } = await core(env, "sso.start", { origin: publicOrigin(req), prompt },
    object({ location: str, saved: str }));
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  headers.append("Set-Cookie", sessionCookie(req, env, STATE_COOKIE, saved, 300, true));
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
  const { access, keys } = await core(env, "sso.redeem", {
    code, verifier: plan.verifier, nonce: plan.nonce, origin: publicOrigin(req),
  }, object({ access: nullable(accessShape), keys: maybe(str) }));
  keep(env, keys);
  const { token } = await openSession(db, access);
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
  return openSession(db, await core(env, "sso.signin", { ...plan, password: b.password }, nullable(accessShape)));
}

export async function handleBackchannelLogout(req: Request, db: SyncKvStorage, env: Config) {
  const raw = await req.text();
  ask("route.body", { length: raw.length, valid: true }, yes);
  const { sid, keys } = await core(env, "sso.ended",
    { token: new URLSearchParams(raw).get("logout_token") ?? "" }, object({ sid: str, keys: maybe(str) }));
  keep(env, keys);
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
    await core(env, "sso.revoke", { token: sid }, yes).catch(() => console.error("Core session revocation failed"));
  }
  return {
    ok: true,
    logout_url: ask("sso.logout", { core: coreOrigin(env), origin: publicOrigin(req) }, str),
  };
}

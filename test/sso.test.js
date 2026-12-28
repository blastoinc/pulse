import test from "node:test";
import assert from "node:assert/strict";
import { KV, runPage } from "./adapter.js";
const { PulseApp } = await import("../src/app.ts");
const { translate } = await import("../src/i18n/catalog.ts");

const base = "https://pulse.example.org", core = "https://core.example.org";
const secret = "fixture-client-secret", password = "correct horse";
const event = "http://schemas.openid.net/event/backchannel-logout";
const roles = {
  admin: ["pulse:read", "pulse:research", "pulse:manage", "pulse:admin"],
  analyst: ["pulse:read", "pulse:research"],
  viewer: ["pulse:read"],
  none: [],
};
const RSA = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const keys = await crypto.subtle.generateKey(
  { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["sign", "verify"]);
const { kty, n, e } = await crypto.subtle.exportKey("jwk", keys.publicKey);
const encode = (value) => Buffer.from(value).toString("base64url");
async function jwt(claims, typ = "JWT", header = {}) {
  const iat = Math.floor(Date.now() / 1000);
  const text = [{ alg: "RS256", kid: "key", typ, ...header }, { iss: core, aud: "pulse", iat, exp: iat + 120, ...claims }]
    .map((part) => encode(JSON.stringify(part))).join(".");
  return text + "." + encode(new Uint8Array(await crypto.subtle.sign(RSA, keys.privateKey, Buffer.from(text))));
}

// A Core with one user, one-use codes and revocable sessions.
function fixture(t, { role = "analyst", env = {} } = {}) {
  const user = { sub: "user-1", email: "ana@example.org", core_role: "member", app_role: role, permissions: roles[role] };
  const live = new Set(), codes = new Map(), requests = [];
  const state = { user, live, requests, online: true, tokenClaims: {} };
  async function serve(url, init) {
    const { pathname, origin, hostname } = new URL(url);
    if (["hn.algolia.com", "www.reddit.com", "api.github.com", "itunes.apple.com", "api.stackexchange.com", "www.federalregister.gov"].includes(hostname))
      return new Response("{}", { status: 404 });
    assert.equal(origin, core);
    if (!state.online) throw Error("offline");
    if (pathname === "/.well-known/jwks.json")
      return Response.json({ keys: [{ kty, n, e, kid: "key", use: "sig", alg: "RS256" }] });
    const data = Object.fromEntries(new URLSearchParams(await new Response(init.body).text()));
    requests.push({ pathname, data });
    assert.equal(init.method, "POST");
    assert.equal(data.client_id, "pulse");
    assert.equal(data.client_secret, secret);
    const { user } = state;
    if (pathname === "/revoke") {
      live.delete(data.token);
      return Response.json({ ok: true });
    }
    if (pathname === "/introspect") {
      assert.equal(data.app, "pulse");
      const claims = data.token.includes(".")
        ? JSON.parse(Buffer.from(data.token.split(".")[1], "base64url")) : { sid: data.token };
      return Response.json(live.has(claims.sid)
        ? { active: true, ...user, sid: claims.sid, app: "pulse", exp: claims.exp ?? Math.floor(Date.now() / 1000) + 600 }
        : { active: false });
    }
    assert.equal(pathname, "/token");
    const sid = "sid-" + requests.length;
    if (data.grant_type === "password") {
      if (state.passwordError) return Response.json({ error: state.passwordError }, { status: 403 });
      if (data.username !== user.email || data.password !== password)
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      live.add(sid);
      return Response.json({ sid, access_token: "unused" });
    }
    const grant = codes.get(data.code);
    codes.delete(data.code);
    const challenge = encode(new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data.code_verifier))));
    if (!grant || grant.redirect_uri !== data.redirect_uri || grant.code_challenge !== challenge)
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    live.add(sid);
    return Response.json({ id_token: await jwt(
      { token_use: "id", sub: user.sub, sid, nonce: grant.nonce, ...state.tokenClaims }) });
  }
  t.mock.method(globalThis, "fetch", serve);
  const db = new KV();
  const app = new PulseApp(db, {
    BLASTO_INVITE_CODES: "TEST", CORE_SSO_URL: core + "/", CORE_SSO_CLIENT_SECRET: secret, ...env,
  });
  const request = (path, { token, cookie, data, method, body, origin = base } = {}) => app.fetch(new Request(origin + path, {
    method: method ?? (data || body ? "POST" : "GET"),
    headers: { ...(token && { Authorization: "Bearer " + token }), ...(cookie && { Cookie: cookie }) },
    body: body ?? (data && JSON.stringify(data)),
  }));
  async function call(path, options, status = 200) {
    const response = await request("/api/" + path, options), result = await response.json();
    assert.equal(response.status, status, path + " " + JSON.stringify(result));
    return { ...result, cookie: response.headers.get("set-cookie") };
  }
  async function begin(origin = base) {
    const response = await request("/api/auth/sso/login", { origin });
    assert.equal(response.status, 302);
    const url = new URL(response.headers.get("Location")), params = Object.fromEntries(url.searchParams);
    codes.set("code", params);
    return { url, params, setCookie: response.headers.get("set-cookie"),
      cookie: response.headers.get("set-cookie").split(";")[0] };
  }
  async function signIn() {
    const { params, cookie } = await begin();
    const response = await request("/api/auth/sso/callback?code=code&state=" + params.state, { cookie });
    assert.equal(response.status, 302);
    return response.headers.getSetCookie().find((c) => c.startsWith("pulse=")).split(";")[0];
  }
  const login = () => call("auth/login", { data: { email: user.email, password } });
  return { app, db, state, serve, request, call, begin, signIn, login };
}

test("Core sign-in uses PKCE, links one account and starts a Lax session", async (t) => {
  const { db, request, call, begin, state } = fixture(t);
  const { url, params, cookie, setCookie } = await begin();
  assert.equal(url.origin + url.pathname, core + "/authorize");
  assert.equal(params.client_id, "pulse");
  assert.equal(params.redirect_uri, base + "/api/auth/sso/callback");
  assert.equal(params.code_challenge_method, "S256");
  assert.equal(params.scope, "openid profile email");
  assert.match(params.code_challenge, /^[\w-]{43}$/);
  assert.ok(params.nonce && params.state);
  assert.match(setCookie, /^blasto_sso_state=.*Path=\/; HttpOnly; SameSite=Lax; Max-Age=300; Secure$/);

  const callback = "/api/auth/sso/callback?code=code&state=" + params.state;
  const response = await request(callback, { cookie });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("Location"), "/");
  const cookies = response.headers.getSetCookie();
  assert.match(cookies[0], /^pulse=.*HttpOnly; SameSite=Lax; Max-Age=86400; Secure$/);
  assert.match(cookies[1], /^blasto_sso_state=;.*Max-Age=0/);
  assert.match(cookies[2], /^blasto_sso_skip=;.*Max-Age=0/);

  const session = cookies[0].split(";")[0];
  const { user } = await call("auth/me", { cookie: session });
  assert.equal(user.email, state.user.email);
  assert.equal(user.role, "member");
  assert.deepEqual(await call("auth/session", { cookie: session }), {
    api_version: "1", authenticated: true, user, sso_enabled: true,
    sso_login_url: "/api/auth/sso/login", cookie: null,
  });
  const stored = db.list({ prefix: "session:" })[0][1];
  assert.equal(stored.app_role, "analyst");
  assert.deepEqual(stored.permissions, roles.analyst);
  assert.ok(stored.core_sid && stored.checked_at);
  // Codes and state work once.
  assert.equal((await request(callback, { cookie })).status, 400);
});

test("a TLS proxy keeps the public redirect address", async (t) => {
  const { begin } = fixture(t);
  assert.equal((await begin("http://pulse.example.org")).params.redirect_uri, base + "/api/auth/sso/callback");
  assert.equal((await begin("http://localhost:8080")).params.redirect_uri,
    "http://localhost:8080/api/auth/sso/callback");
});

test("callback refuses wrong state, forged identity tokens and users without Pulse access", async (t) => {
  const { db, begin, request, state } = fixture(t);
  const callback = async (query = "") => {
    const { params, cookie } = await begin();
    return request("/api/auth/sso/callback?code=code&state=" + (query || params.state), { cookie });
  };
  assert.equal((await callback("wrong")).status, 400);
  assert.equal((await request("/api/auth/sso/callback?code=code&state=x")).status, 400);
  for (const claims of [{ nonce: "wrong" }, { aud: "vibe" }, { iss: "https://other.example.org" }, { exp: 1 },
    { token_use: "access" }]) {
    state.tokenClaims = claims;
    assert.equal((await callback()).status, 400, JSON.stringify(claims));
  }
  state.tokenClaims = {};
  Object.assign(state.user, { app_role: "none", permissions: [] });
  const denied = await callback();
  assert.equal(denied.status, 403);
  assert.match(denied.headers.get("Content-Type"), /text\/html/);
  assert.match(await denied.text(), /ssoError = "ssoDenied"/);
  assert.equal(db.list({ prefix: "session:" }).length, 0);
  assert.equal(db.list({ prefix: "user:" }).length, 0);
  // Extra permissions and Core owners get in without a Pulse role.
  state.user.permissions = ["pulse:read"];
  assert.equal((await callback()).status, 302);
  Object.assign(state.user, { core_role: "owner", permissions: [] });
  assert.equal((await callback()).status, 302);
});

test("Core permissions map to Pulse roles and viewers are read-only", async (t) => {
  const { db, call, login, state } = fixture(t, { role: "admin" });
  const idea = { title: "Delay logs", problem: "Too many calls" };
  let { token, user } = await login();
  assert.equal(user.role, "owner");
  assert.equal(db.get("owner"), user.id);
  const { opportunity } = await call("opportunities", { token, data: idea }, 201);
  await call("migrations/status", { token });

  const use = async (role, permissions = roles[role]) => {
    Object.assign(state.user, { app_role: role, permissions });
    ({ token, user } = await login());
  };
  await use("analyst");
  assert.equal(user.role, "member");
  await call("opportunities", { token, data: idea }, 201);
  await call("migrations/status", { token }, 403);
  await use("viewer");
  assert.equal(user.role, "viewer");
  assert.equal((await call("opportunities", { token })).opportunities.length, 2);
  const path = "opportunities/" + opportunity.id;
  for (const [route, options] of [
    ["opportunities", { data: idea }],
    ["research/runs", { data: {} }],
    [path, { data: { title: "Changed" }, method: "PATCH" }],
    [path, { method: "DELETE" }],
    [path + "/stress-test", { data: {} }],
    [path + "/send-to-vibe", { data: {} }],
    ["worksheets", { data: { opportunity_id: opportunity.id } }],
    ["projects/" + opportunity.id + "/shares", { data: { email: "other@example.org" } }],
    ["settings", { data: { email_notifications: true }, method: "PATCH" }],
    ["trust/kill-switch/pause", { data: {} }],
    ["recovery/snapshots", { data: {} }],
  ]) assert.equal((await call(route, { token, ...options }, 403)).error, translate("en", "readOnly"));
  await call("help/ask", { token, data: { messages: [{ role: "user", content: "How do scores work?" }] } });
  const { settings } = await call("settings", { token, data: { preferred_language: "es" }, method: "PATCH" });
  assert.equal(settings.preferred_language, "es");
  // Custom denials and grants in Core apply as well.
  await use("analyst", ["pulse:read"]);
  assert.equal(user.role, "viewer");
  await use("none", ["pulse:research"]);
  assert.equal(user.role, "member");
  assert.equal(db.list({ prefix: "user:" }).length, 1);
});

test("parts of one view that load together share one check with Core", async (t) => {
  let now = Date.now();
  const { db, request, signIn, state } = fixture(t);
  t.mock.method(Date, "now", () => now);
  const checks = () => state.requests.filter((r) => r.pathname === "/introspect").length;
  const cookie = await signIn();
  const together = async () => {
    const before = checks();
    const all = await Promise.all(["opportunities", "settings", "license/status", "bootstrap"].map((path) => request("/api/" + path, { cookie })));
    return [checks() - before, all.map((response) => response.status)];
  };
  now += 16000;
  assert.deepEqual(await together(), [1, [200, 200, 200, 200]]);
  // An outage refuses all of them, and its failure is never kept.
  now += 16000;
  state.online = false;
  assert.deepEqual((await together())[1], [503, 503, 503, 503]);
  state.online = true;
  assert.deepEqual(await together(), [1, [200, 200, 200, 200]]);
  // Withdrawn access ends every waiting request.
  now += 16000;
  state.live.clear();
  assert.deepEqual(await together(), [1, [401, 401, 401, 401]]);
  assert.equal(db.list({ prefix: "session:" }).length, 0);
});

test("sessions are checked every 15 seconds and end when Core withdraws access", async (t) => {
  let now = Date.now();
  const { db, call, signIn, state } = fixture(t);
  t.mock.method(Date, "now", () => now);
  const checks = () => state.requests.filter((r) => r.pathname === "/introspect").length;
  const cookie = await signIn(), before = checks();
  await call("auth/me", { cookie });
  assert.equal(checks(), before);
  now += 16000;
  Object.assign(state.user, { app_role: "viewer", permissions: roles.viewer });
  assert.equal((await call("auth/me", { cookie })).user.role, "viewer");
  assert.equal(checks(), before + 1);
  // An outage refuses requests but keeps the session.
  now += 16000;
  state.online = false;
  await call("auth/me", { cookie }, 503);
  state.online = true;
  await call("auth/me", { cookie });
  now += 16000;
  Object.assign(state.user, { app_role: "none", permissions: [] });
  await call("auth/me", { cookie }, 401);
  assert.equal(db.list({ prefix: "session:" }).length, 0);
});

test("backchannel logout accepts only Core's logout token", async (t) => {
  const { db, call, signIn } = fixture(t);
  const cookie = await signIn();
  const sid = db.list({ prefix: "session:" })[0][1].core_sid;
  const post = async (token, status) => call("auth/sso/backchannel-logout",
    { body: new URLSearchParams({ logout_token: token }) }, status);
  const claims = { sub: "user-1", sid, jti: "1", events: { [event]: {} } };
  const valid = await jwt(claims, "logout+jwt");
  const [header, , signature] = valid.split(".");
  for (const token of [
    "", await jwt(claims), await jwt({ ...claims, aud: "vibe" }, "logout+jwt"),
    await jwt({ ...claims, iss: "https://other.example.org" }, "logout+jwt"),
    await jwt({ ...claims, exp: 1 }, "logout+jwt"), await jwt({ ...claims, events: {} }, "logout+jwt"),
    await jwt({ ...claims, nonce: "x" }, "logout+jwt"), await jwt(claims, "logout+jwt", { alg: "none" }),
    await jwt(claims, "logout+jwt", { kid: "other" }),
    [header, encode(JSON.stringify({ iss: core, aud: "pulse", iat: 1, exp: 9999999999, ...claims })), signature].join("."),
  ]) await post(token, 400);
  await call("auth/me", { cookie });
  assert.equal((await post(valid, 200)).ok, true);
  assert.ok(db.get("revoked_sid:" + sid));
  // This applies at once, without waiting for the next check.
  await call("auth/me", { cookie }, 401);
});

test("signing out revokes the Core session and returns its sign-out page", async (t) => {
  const { db, call, signIn, state } = fixture(t);
  const logout_url = core + "/logout?post_logout_redirect_uri=" + encodeURIComponent(base + "/");
  for (const online of [true, false]) {
    state.online = true;
    const cookie = await signIn();
    const sid = db.list({ prefix: "session:" })[0][1].core_sid;
    state.online = online;
    const result = await call("auth/logout", { cookie, data: {} });
    assert.equal(result.ok, true);
    assert.equal(result.logout_url, logout_url);
    assert.match(result.cookie, /^pulse=;.*Max-Age=0/);
    assert.equal(state.live.has(sid), !online);
    await call("auth/me", { cookie }, 401);
  }
});

test("older clients sign in with a password that Core checks", async (t) => {
  const { db, call, login, state } = fixture(t);
  const { token, user, ok, cookie } = await login();
  assert.equal(ok, true);
  assert.deepEqual(Object.keys(user).sort(), ["email", "id", "role", "workspace_id"]);
  assert.match(cookie, /^pulse=.*SameSite=Lax/);
  assert.equal((await call("auth/me", { token })).user.id, user.id);
  const { data } = state.requests.find((r) => r.pathname === "/token");
  assert.equal(data.grant_type, "password");
  assert.equal(data.scope, "openid profile email");
  assert.doesNotMatch(JSON.stringify([...db]), new RegExp(password + "|" + secret));
  assert.equal((await call("auth/login", { data: { username: user.email, password } })).user.id, user.id);
  await call("auth/login", { data: { email: user.email, password: "incorrect" } }, 401);
  for (const [error, key] of [["access_denied", "ssoDenied"], ["mfa_required", "ssoMfa"]]) {
    state.passwordError = error;
    assert.equal((await call("auth/login", { data: { email: user.email, password } }, 403)).error, translate("en", key));
  }
  for (const action of ["setup", "register", "forgot-password", "reset-password"])
    await call("auth/" + action, { data: { email: "x@example.org", password, invite_code: "TEST", token: "x" } }, 403);
  const guest = await call("auth/me", {}, 401);
  assert.equal(guest.setup_required, false);
});

test("Core access tokens work for Pulse clients only", async (t) => {
  const { db, call, state } = fixture(t);
  state.live.add("native");
  const claims = { token_use: "access", sub: "user-1", sid: "native", app: "pulse", azp: "pulse-mobile", aud: "pulse-mobile" };
  await call("auth/me", { token: await jwt({ ...claims, app: "vibe" }) }, 401);
  await call("auth/me", { token: await jwt({ ...claims, sid: "ended" }) }, 401);
  assert.equal(state.requests.length, 1);
  const token = await jwt(claims);
  assert.equal((await call("auth/me", { token })).user.email, state.user.email);
  await call("opportunities", { token });
  assert.equal(state.requests.length, 2);
  assert.ok(!JSON.stringify([...db]).includes(token));
  // A token that Pulse has not seen can still sign out.
  await call("auth/logout", { token: await jwt({ ...claims, jti: "2" }), data: {} });
  assert.ok(!state.live.has("native"));
  await call("auth/me", { token }, 401);
});

test("existing accounts keep their work and links never move between Core users", async (t) => {
  const { db, call, login, state } = fixture(t);
  await call("health"); // Finish starting before another app opens the same data.
  const local = new PulseApp(db, { BLASTO_INVITE_CODES: "TEST" });
  const post = (path, data) => local.fetch(new Request(base + "/api/auth/" + path,
    { method: "POST", body: JSON.stringify(data) }));
  const account = { email: "ana@example.org", password };
  const before = await (await post("setup", { ...account, invite_code: "TEST" })).json();
  // A local session does not skip Core.
  await call("auth/me", { token: before.token }, 401);
  const { user } = await login();
  assert.equal(user.id, before.user.id);
  assert.equal(user.workspace_id, before.user.workspace_id);

  db.put("share:project:ana@example.org", { project_id: "project", email: "ana@example.org", role: "viewer" });
  state.user.email = "ana.new@example.org";
  const { user: renamed, token } = await login();
  assert.equal(renamed.id, user.id);
  assert.equal(renamed.email, "ana.new@example.org");
  assert.equal(db.get("user:ana@example.org"), undefined);
  assert.equal(db.get("share:project:ana.new@example.org").email, "ana.new@example.org");
  state.user.sub = "user-2";
  await call("auth/login", { data: { email: state.user.email, password } }, 409);

  // Core sessions stop when shared sign-in is turned off. The local password still works.
  const response = await local.fetch(new Request(base + "/api/auth/me", { headers: { Authorization: "Bearer " + token } }));
  assert.equal(response.status, 401);
  assert.equal((await post("login", { ...account, email: "ana.new@example.org" })).status, 200);
});

test("Send to Vibe names a linked account by its Core user ID", async (t) => {
  const { call, signIn, serve, state } = fixture(t, {
    role: "admin", env: { VIBE_URL: "https://vibe.blasto.dev", VIBE_API_TOKEN: "vibe-secret" },
  });
  const imports = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!String(url).startsWith("https://vibe.blasto.dev/")) return serve(url, init);
    imports.push(new Headers(init.headers));
    return Response.json({ ok: true }, { status: 201 });
  });
  // Without an email in Core, Pulse makes up an address that Vibe does not know.
  for (const email of ["ana@example.org", undefined]) {
    state.user.email = email;
    const cookie = await signIn();
    const { user } = await call("auth/me", { cookie });
    const { opportunity } = await call("opportunities",
      { cookie, data: { title: "Delay logs", problem: "Too many calls" } }, 201);
    assert.equal((await call("opportunities/" + opportunity.id + "/send-to-vibe", { cookie, data: {} })).sent, true);
    assert.equal(imports.at(-1).get("x-blasto-user-id"), state.user.sub);
    assert.notEqual(user.id, state.user.sub);
    assert.equal(imports.at(-1).get("x-blasto-user-email"), user.email);
  }
});

test("server requests prefer the Core service binding", async (t) => {
  let bound = 0, serve;
  const CORE = { async fetch(input, init) {
    const request = new Request(input, init);
    bound++;
    return serve(request.url, { method: request.method, body: await request.text() });
  } };
  const context = fixture(t, { env: { CORE } });
  serve = context.serve;
  await context.signIn();
  assert.ok(bound >= 2);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test("standalone mode keeps local accounts and hides shared sign-in", async (t) => {
  const { request, call } = fixture(t, { env: { CORE_SSO_URL: "" } });
  const { cookie, token } = await call("auth/setup", { data: { email: "a@example.org", password, invite_code: "TEST" } });
  assert.match(cookie, /SameSite=Strict/);
  const session = await call("auth/session", {});
  assert.equal(session.authenticated, false);
  assert.equal(session.sso_enabled, false);
  assert.equal((await call("auth/logout", { token, data: {} })).logout_url, undefined);
  await call("auth/sso/login", {}, 404);
  await call("auth/sso/callback", {}, 404);
  await call("auth/sso/backchannel-logout", { body: "logout_token=x" }, 404);
  assert.match(await (await request("/")).text(), /ssoLogin = ""/);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test("Turnstile does not gate Core PKCE callback or bearer calls", async (t) => {
  const { request, signIn, call } = fixture(t, {
    env: { TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET_KEY: "secret-key" },
  });
  const cookie = await signIn();
  assert.equal((await call("auth/me", { cookie })).user.email, "ana@example.org");
  await call("auth/login", { data: { email: "ana@example.org", password } }, 400);
  const callback = await request("/api/auth/sso/callback?code=code&state=x");
  assert.equal(callback.status, 400);
});

test("the sign-in page offers Core and signs out everywhere in both languages and themes", async (t) => {
  const { app, request, login } = fixture(t, { role: "viewer" });
  const { token } = await login();
  async function open(html, authorization) {
    const elements = {}, location = { hash: "", search: "", href: base + "/" };
    const context = {
      window: { addEventListener() {} }, history: { replaceState() {} }, location, scrollTo() {},
      navigator: { languages: ["en"], language: "en" }, localStorage: { theme: "light" },
      sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
      document: {
        getElementById() { return null; },
        querySelector: (key) => (elements[key] ??= { value: "" }),
        documentElement: { classList: { toggle() {} } },
      },
      fetch: (path, options) => app.fetch(new Request(base + path, {
        ...options, headers: { ...options.headers, ...(authorization && { Authorization: "Bearer " + authorization }) },
      })),
    };
    await runPage(html, context);
    return { context, elements, location };
  }
  const guest = await open(await (await request("/api/auth/sso/callback")).text());
  for (const dark of [true, false]) {
    guest.context.BlastoUI.setPreference(dark ? "dark" : "light");
    for (const lang of ["en", "es"]) {
      await guest.elements["#language"].onchange({ target: { value: lang } });
      assert.equal(guest.elements["#logout"].hidden, true);
      assert.equal(guest.elements["#logout"].textContent, translate(lang, "logout"));
      const page = guest.elements.main.innerHTML;
      assert.ok(page.includes('href="/api/auth/sso/login">' + translate(lang, "ssoLogin")));
      assert.ok(page.includes(translate(lang, "ssoFailed")));
      assert.match(page, /id="loginAlert"/);
      assert.match(page, /class="login-alert"/);
      assert.match(page, /role="alert"/);
      assert.match(page, /aria-live="assertive"/);
      assert.match(page, /login-alert-icon/);
      assert.doesNotMatch(page, /id="loginAlert"[^>]*\shidden/);
      assert.doesNotMatch(page, /<p role="alert">/);
      assert.doesNotMatch(page, /<form/);
    }
  }
  const viewer = await open(await (await request("/", { cookie: "pulse=" + token })).text(), token);
  assert.ok(viewer.elements.main.innerHTML.includes(translate("en", "readOnly")));
  assert.doesNotMatch(viewer.elements.main.innerHTML, /id="run"/);
  assert.equal(viewer.elements["#logout"].hidden, false);
  assert.equal(viewer.elements["#logout"].textContent, translate("en", "logout"));
  await viewer.context.click({ action: "logout" });
  assert.equal(viewer.elements["#logout"].hidden, true);
  assert.equal(viewer.location.href, core + "/logout?post_logout_redirect_uri=" + encodeURIComponent(base + "/"));
});

test("Help sends the SSO session only to the issuing Core", async (t) => {
  const other = "https://other.example.org";
  const { db, call, login, serve } = fixture(t, { env: { CORE_URL: core } });
  const help = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/api/help/ask") {
      help.push({ origin: parsed.origin, authorization: init.headers.Authorization });
      return Response.json({ ai_configured: true, answer: "Scores use five signals", provider: "example", model: "test" });
    }
    if (parsed.origin === other) {
      help.push({ origin: parsed.origin, authorization: init.headers?.Authorization });
      return Response.json({ ai_configured: true, answer: "leaked", provider: "example", model: "test" });
    }
    return serve(url, init);
  });
  const { token } = await login();
  const sid = db.list({ prefix: "session:" })[0][1].core_sid;
  const ask = () => call("help/ask", { token, data: { messages: [{ role: "user", content: "How do scores work?" }] } });
  const connected = await ask();
  assert.equal(connected.ai_configured, true);
  assert.deepEqual(help, [{ origin: core, authorization: "Bearer " + sid }]);
  help.length = 0;
  const isolatedApp = fixture(t, { env: { CORE_URL: other } });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/api/help/ask") {
      help.push({ origin: parsed.origin, authorization: init.headers.Authorization });
      return Response.json({ ai_configured: true, answer: "leaked", provider: "example", model: "test" });
    }
    return isolatedApp.serve(url, init);
  });
  const isolatedLogin = await isolatedApp.login();
  const isolated = await isolatedApp.call("help/ask", {
    token: isolatedLogin.token, data: { messages: [{ role: "user", content: "How do scores work?" }] },
  });
  assert.equal(isolated.ai_configured, false);
  assert.equal(help.length, 0);
  assert.ok(!JSON.stringify(isolated).includes(sid));
});

test("viewers can open an existing worksheet from Opportunities", async (t) => {
  const { app, request, call, login, state } = fixture(t, { role: "admin" });
  const { token: owner } = await login();
  const { opportunity } = await call("opportunities", { token: owner, data: { title: "Delay logs", problem: "Too many calls" } }, 201);
  await call("worksheets", { token: owner, data: { opportunity_id: opportunity.id } }, 201);
  Object.assign(state.user, { app_role: "viewer", permissions: roles.viewer });
  const { token } = await login();
  const elements = {};
  const context = {
    window: { addEventListener() {} }, history: { replaceState() {} },
    location: { hash: "", search: "", href: base + "/" }, scrollTo() {},
    navigator: { languages: ["en"], language: "en" }, localStorage: { theme: "light" },
    sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    document: {
      getElementById() { return null; },
      querySelector: (key) => (elements[key] ??= { value: "" }),
      documentElement: { classList: { toggle() {} } },
    },
    fetch: (path, options) => app.fetch(new Request(base + path, {
      ...options, headers: { ...options.headers, Authorization: "Bearer " + token },
    })),
  };
  await runPage(await (await request("/", { cookie: "pulse=" + token })).text(), context);
  await context.page(1);
  assert.match(elements["#cards"].innerHTML, /data-action="worksheet"/);
  assert.doesNotMatch(elements["#cards"].innerHTML, /data-action="stress"|data-action="send"/);
  await context.click({ action: "worksheet", key: opportunity.id });
  assert.match(elements.main.innerHTML, /Export Markdown/);
  assert.match(elements.main.innerHTML, /id="plan"/);
  assert.doesNotMatch(elements.main.innerHTML, /Save decisions|data-action="stress"/);
});

test("a live Pulse session loads the app and a missing session starts one silent Core check", async (t) => {
  const { app, request, signIn, login } = fixture(t);
  const guest = await request("/");
  assert.equal(guest.status, 302);
  const guestUrl = new URL(guest.headers.get("Location"));
  assert.equal(guestUrl.origin + guestUrl.pathname, core + "/authorize");
  assert.equal(guestUrl.searchParams.get("prompt"), "none");
  assert.equal(guest.headers.get("Content-Type"), null);

  const silent = await request("/api/auth/sso/login?prompt=none");
  assert.equal(silent.status, 302);
  const silentUrl = new URL(silent.headers.get("Location"));
  assert.equal(silentUrl.origin + silentUrl.pathname, core + "/authorize");
  assert.equal(silentUrl.searchParams.get("prompt"), "none");
  const silentCookies = silent.headers.getSetCookie();
  assert.match(silentCookies[0], /^blasto_sso_state=.*\.none; Path=\/; HttpOnly; SameSite=Lax; Max-Age=300; Secure$/);
  // Core has not answered yet, so neither way to start the check may pause the next one.
  for (const started of [guest, silent])
    assert.deepEqual(started.headers.getSetCookie().map((c) => c.split("=")[0]), ["blasto_sso_state"]);
  // An abandoned check leaves nothing behind, and the next visit asks again.
  const retry = await request("/", { cookie: silentCookies[0].split(";")[0] });
  assert.equal(new URL(retry.headers.get("Location")).searchParams.get("prompt"), "none");

  const cookie = await signIn();
  const signed = await request("/", { cookie });
  assert.equal(signed.status, 200);
  const html = await signed.text();
  assert.match(html, /ssoLogin = "\/api\/auth\/sso\/login"/);
  const { token } = await login();
  assert.equal((await request("/", { cookie: "pulse=" + token })).status, 200);

  async function open(page, session) {
    const elements = {}, location = { hash: "", search: "", href: base + "/" };
    const context = {
      window: { addEventListener() {} }, history: { replaceState() {} }, location, scrollTo() {},
      navigator: { languages: ["en"], language: "en" }, localStorage: { theme: "light" },
      sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
      document: {
        getElementById() { return null; },
        querySelector: (key) => (elements[key] ??= { value: "" }),
        documentElement: { classList: { toggle() {} } },
      },
      fetch: (path, options) => app.fetch(new Request(base + path, {
        ...options, headers: { ...options.headers, Cookie: session },
      })),
    };
    await runPage(page, context);
    return { elements };
  }
  const loaded = await open(html, cookie);
  assert.equal(loaded.elements["#logout"].hidden, false);
  assert.doesNotMatch(loaded.elements.main.innerHTML, /ssoLogin|Sign in with Blasto Core|class="blasto-signin-card"/);
});

test("only a silent check that comes back signed out pauses the next one, for 90 seconds", async (t) => {
  const { app, request, begin, signIn, state: fake } = fixture(t);
  const started = await request("/api/auth/sso/login?prompt=none");
  const stateCookie = started.headers.getSetCookie()[0].split(";")[0];
  const state = new URL(started.headers.get("Location")).searchParams.get("state");
  const quiet = await request("/api/auth/sso/callback?error=login_required&state=" + state, { cookie: stateCookie });
  assert.equal(quiet.status, 302);
  assert.equal(quiet.headers.get("Location"), "/");
  const wait = quiet.headers.getSetCookie().find((c) => c.startsWith("blasto_sso_skip="));
  assert.equal(wait, "blasto_sso_skip=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=90; Secure");
  const skip = wait.split(";")[0];
  const card = await request("/", { cookie: skip });
  assert.equal(card.status, 200);
  const page = await card.text();
  assert.match(page, /ssoLogin = "\/api\/auth\/sso\/login"/);
  assert.doesNotMatch(page, /ssoError = "sso/);

  const again = await request("/", { cookie: skip });
  assert.equal(again.status, 200);

  const cookie = await signIn();
  const logout = await request("/api/auth/logout", { cookie, data: {} });
  assert.equal(logout.status, 200);
  const after = logout.headers.getSetCookie();
  assert.match(after[0], /^pulse=;.*Max-Age=0/);
  assert.equal(after.length, 1);

  const deniedStart = await begin();
  const denied = await request("/api/auth/sso/callback?error=access_denied&state=" + deniedStart.params.state, {
    cookie: deniedStart.cookie,
  });
  assert.equal(denied.status, 403);
  assert.match(await denied.text(), /ssoError = "ssoDenied"/);
  // A refusal, a bad callback or an outage says nothing about being signed out.
  const outage = await request("/api/auth/sso/login?prompt=none");
  const outageState = new URL(outage.headers.get("Location")).searchParams.get("state");
  fake.online = false;
  const failed = await request("/api/auth/sso/callback?code=code&state=" + outageState, {
    cookie: outage.headers.getSetCookie()[0].split(";")[0],
  });
  fake.online = true;
  assert.equal(failed.status, 503);
  const forged = await request("/api/auth/sso/callback?error=login_required&state=other", { cookie: stateCookie });
  assert.equal(forged.status, 400);
  // The same answer to a sign-in that the visitor started is an error, not a silent check.
  const asked = await begin();
  const refused = await request("/api/auth/sso/callback?error=login_required&state=" + asked.params.state, { cookie: asked.cookie });
  assert.equal(refused.status, 400);
  for (const response of [denied, failed, forged, refused])
    assert.ok(!response.headers.getSetCookie().some((c) => c.startsWith("blasto_sso_skip=")));

  // Every way to sign in ends the pause.
  const resumed = await begin();
  const callback = await request("/api/auth/sso/callback?code=code&state=" + resumed.params.state, { cookie: resumed.cookie + "; " + skip });
  const typed = await request("/api/auth/login", { cookie: skip, data: { email: fake.user.email, password } });
  for (const response of [callback, typed]) {
    const cookies = response.headers.getSetCookie();
    assert.ok(cookies.some((c) => /^pulse=./.test(c)));
    assert.ok(cookies.includes("blasto_sso_skip=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"));
  }
  assert.ok(!Object.hasOwn(await typed.json(), "wait"));

  async function open(html) {
    const elements = {}, location = { hash: "", search: "", href: base + "/" };
    const context = {
      window: { addEventListener() {} }, history: { replaceState() {} }, location, scrollTo() {},
      navigator: { languages: ["en"], language: "en" }, localStorage: { theme: "light" },
      sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
      document: {
        getElementById() { return null; },
        querySelector: (key) => (elements[key] ??= { value: "" }),
        documentElement: { classList: { toggle() {} } },
      },
      fetch: (path, options) => app.fetch(new Request(base + path, {
        ...options, headers: { ...options.headers, Cookie: skip },
      })),
    };
    await runPage(html, context);
    return { elements };
  }
  const guest = await open(page);
  assert.equal(guest.elements["#logout"].hidden, true);
  assert.ok(guest.elements.main.innerHTML.includes('href="/api/auth/sso/login">' + translate("en", "ssoLogin")));
});

test("switcher uses Core scopes and Admin permissions from the requesting session", async t => {
  const { db, call, state, login } = fixture(t, { role: "admin", env: {
    PULSE_URL: "https://pulse.test", CORE_URL: "https://core.test", ADMIN_PUBLIC_URL: "https://admin.test",
    verifiedManifest: () => ({ access: "active", state: "active", tenant_id: "one", entitlements: { products: ["*"] } }),
  } });
  state.user.product_scopes = ["pulse"];
  const first = await login();
  state.user.permissions = [...roles.admin, null, "admin:read"];
  state.user.product_scopes = ["core"];
  const second = await login();
  const stored = db.list({ prefix: "session:" }).map(([, session]) => session);
  assert.deepEqual(stored.find(s => s.product_scopes?.includes("core"))?.permissions, [...roles.admin, "admin:read"]);
  const ids = async ({ token }) => (await call("app-switcher", { token })).switcher.entitled_apps.map(a => a.id);
  assert.deepEqual(await ids(first), ["command-center", "core", "vibe", "pulse", "bots", "admin"]);
  assert.deepEqual(await ids(second), ["command-center", "core", "vibe", "pulse", "bots", "admin"]);
});

test("theme preference uses the Core session without exposing it", async (t) => {
  const { app, state, login, call, serve } = fixture(t, { role: "viewer" });
  const { token } = await login();
  const [sid] = state.live, seen = [];
  let saved = "dark";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!String(url).endsWith("/api/profile/theme")) return serve(url, init);
    seen.push({ url, method: init.method, authorization: init.headers.Authorization });
    if (init.method === "PUT") saved = JSON.parse(init.body).theme_preference;
    return Response.json({ theme_preference: saved });
  });
  const read = await call("profile/theme", { token });
  assert.equal(read.theme_preference, "dark");
  assert.equal(read.synced, true);
  // Viewers may choose their own theme.
  const written = await call("profile/theme", { token, method: "PUT", data: { theme_preference: "light" } });
  assert.equal(written.synced, true);
  assert.equal(saved, "light");
  assert.deepEqual(seen, ["GET", "PUT"].map(method =>
    ({ url: core + "/api/profile/theme", method, authorization: "Bearer " + sid })));
  assert.ok(!JSON.stringify([read, written]).includes(sid));
  // The optional service binding carries the same request.
  const bound = [];
  app.client.env.CORE = { fetch: async (request, init) => {
    const url = request.url ?? String(request);
    if (!url.endsWith("/api/profile/theme")) return serve(url, init ?? request);
    bound.push(request.headers.get("Authorization"));
    return Response.json({ theme_preference: "system" });
  } };
  assert.equal((await call("profile/theme", { token })).theme_preference, "system");
  assert.deepEqual(bound, ["Bearer " + sid]);
});

test("memory sync prefers a dedicated Core service token only at the SSO issuer", async t => {
  const issued = crypto.randomUUID(), manual = crypto.randomUUID();
  const { signIn, call, serve, state } = fixture(t, { role: "admin", env: { CORE_CONTEXT_SERVICE_TOKEN: issued } });
  const cookie = await signIn();
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (new URL(url).pathname !== "/api/context/system/sync") return serve(url, init);
    sent.push({ url, headers: new Headers(init.headers), data: JSON.parse(init.body) });
    return Response.json({ ok: true });
  });
  const configure = core_url => call("context/system/settings", { cookie, method: "PUT", data: {
    peers: { core_url }, peer_tokens: { core_token: manual },
  } });
  const settings = await configure(core);
  const sync = await call("context/system/sync", { cookie, data: {} });
  assert.equal(sync.peer_status.core.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].data.user_ref, state.user.sub);
  assert.ok(sent[0].headers.get("authorization") === "Bearer " + issued);
  assert.ok(!sent[0].headers.has("cookie"));
  await configure("https://other.example.org");
  await call("context/system/sync", { cookie, data: {} });
  assert.equal(sent.length, 2);
  assert.ok(sent[1].headers.get("authorization") === "Bearer " + manual);
  const visible = JSON.stringify([settings, sync, ...sent.map(row => row.data)]);
  for (const credential of [issued, manual, secret]) assert.ok(!visible.includes(credential));
});

import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { ask, bool, either, list, maybe, num, object, oneOf, pack, str } from "../src/blasto-runtime.ts";
import { PulseApp } from "../src/app.ts";
import { License } from "../src/licensing.ts";
import { runtime } from "../src/runtime.ts";
import { catalogs, render } from "../src/i18n/catalog.ts";

function storage() {
  const data = new Map();
  return {
    data,
    get: key => structuredClone(data.get(key)),
    put: (key, value) => { data.set(key, structuredClone(value)); },
    delete: key => data.delete(key),
    list: ({ prefix = "" } = {}) => new Map([...data].filter(([key]) => key.startsWith(prefix)).sort()),
  };
}

/** Replace the compiled rules with a module that prints this text, or traps. */
function broken(t, output) {
  t.mock.method(WebAssembly, "Instance", function (_, { wasi_snapshot_preview1: wasi }) {
    const memory = new WebAssembly.Memory({ initial: 1 });
    // Instance.prototype.exports has only a getter, so an assignment would throw and look like a trap.
    Object.defineProperty(this, "exports", { value: {
      memory,
      _start() {
        if (output === undefined) throw new WebAssembly.RuntimeError("unreachable");
        const bytes = new TextEncoder().encode(output + "\n");
        new Uint8Array(memory.buffer).set(bytes, 64);
        new Uint32Array(memory.buffer).set([64, bytes.length], 0);
        wasi.fd_write(1, 0, 1, 16);
      },
    } });
  });
}
/** Run the compiled rules, but replace the answers of the operations listed here. */
function altered(t, answers) {
  const Real = WebAssembly.Instance;
  t.mock.method(WebAssembly, "Instance", function (program, { wasi_snapshot_preview1: wasi }) {
    let memory = new WebAssembly.Memory({ initial: 40 });
    Object.defineProperty(this, "exports", { value: {
      get memory() { return memory; },
      _start() {
        wasi.args_sizes_get(0, 4);
        const [count, size] = new Uint32Array(memory.buffer, 0, 2);
        wasi.args_get(16, 64);
        const op = new TextDecoder().decode(new Uint8Array(memory.buffer, 64, size)).split("\0")[count - 2];
        if (!Object.hasOwn(answers, op)) {
          const real = new Real(program, { wasi_snapshot_preview1: wasi });
          memory = real.exports.memory;
          return real.exports._start();
        }
        const bytes = new TextEncoder().encode(answers[op] + "\n");
        new Uint8Array(memory.buffer).set(bytes, 64);
        new Uint32Array(memory.buffer).set([64, bytes.length], 0);
        wasi.fd_write(1, 0, 1, 16);
      },
    } });
  });
}
const outputs = [undefined, "", "not json", "{", "null", "{}", "[]", "false", "1", '"yes"', '{"allowed":true}',
  '{"signed":true,"extra":1}', "!200 fine", "!abc", "!999 no"];

test("the mocks deliver the answer they are given", t => {
  broken(t, "true");
  assert.equal(ask("auth.live", {}, bool), true);
  t.mock.restoreAll();
  altered(t, { "auth.live": "true" });
  assert.equal(ask("auth.live", {}, bool), true);
  assert.equal(ask("workspace.sso", {}, bool), false);
});

test("answers must match their shape exactly", t => {
  const shape = object({ step: oneOf("a", "b"), count: maybe(num), flags: list(bool) });
  assert.deepEqual(shape({ step: "a", flags: [true] }), { step: "a", flags: [true] });
  for (const wrong of [null, [], {}, { step: "c", flags: [] }, { step: "a", flags: [1] }, { step: "a", flags: [], more: 1 },
    { step: "a", flags: [], count: "1" }, { step: "a", flags: [], count: NaN }])
    assert.throws(() => shape(wrong), { status: 503, message: "rulesUnavailable" });
  assert.throws(() => either(str, num)(true), { status: 503 });
  // The host never accepts a refusal with a success status.
  broken(t, "!200 fine");
  assert.throws(() => ask("auth.live", {}, bool), { status: 503 });
});

test("unknown operations and oversized facts are refused", () => {
  assert.throws(() => ask("auth.unknown", {}, bool), { status: 503, message: "rulesUnavailable" });
  assert.throws(() => ask("nothing.here", {}, bool), { status: 503 });
  assert.throws(() => ask("auth.live", { padding: "x".repeat(1100000) }, bool), { status: 413 });
});

test("facts keep JSON types and survive any text", () => {
  assert.deepEqual({ ...pack({ a: null, b: "1", c: 1, d: undefined }) }, { a: "null", b: '"1"', c: "1" });
  for (const value of [null, [], "x", 1, undefined]) assert.equal(pack(value), null);
  for (const text of ["\0", "\ud800", "\\ud800", "é\u2028🍎", '"\\"', "{{url}}"])
    assert.equal(ask("workspace.required", { input: "a" + text + "b" }, str), "a" + text.toWellFormed() + "b");
  assert.equal(render("en", { $join: ["{{count}}", { $t: "readyBody", vars: { count: "{{x}}" } }] }).startsWith("{{count}}"), true);
});

test("identifiers with slashes match in every escape form", () => {
  const origin = "https://core.example";
  const saved = ask("workspace.settings", {
    b: pack({ email_notifications: true, core_url: origin }),
    settings: pack({ core_url: origin, vibe_url: "", email_notifications: false }),
  }, value => value);
  assert.equal(saved.settings.email_notifications, true);
  assert.equal(saved.settings.core_url, origin);
  const now = Date.now();
  const claims = aud => pack({ iss: origin, aud, exp: now / 1000 + 60, iat: now / 1000 });
  const token = aud => ask("sso.claims", {
    header: pack({ alg: "RS256", typ: "JWT" }), claims: claims(aud), parts: 3, typ: "JWT", issuer: origin, client: "apps/pulsé", now,
  }, bool);
  assert.equal(token("apps/pulsé"), true);
  for (const aud of ["pulse", "", undefined, ["apps/pulsé"]]) assert.throws(() => token(aud), { status: 400 });
});

test("a broken module refuses every app route", async t => {
  const db = storage();
  const app = new PulseApp(db);
  await app.fetch(new Request("https://pulse.example/api/health"));
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected request"); });
  const before = db.data.size;
  for (const output of [...outputs, "true"]) {
    t.mock.restoreAll();
    t.mock.method(console, "error", () => {});
    broken(t, output);
    for (const [method, path] of [["GET", "/"], ["GET", "/api/settings"], ["POST", "/api/auth/setup"], ["DELETE", "/api/opportunities/x"],
      ["POST", "/api/recovery/rollback"], ["PUT", "/api/profile/theme"], ["GET", "/api/trust/audit"], ["POST", "/api/waitlist"]]) {
      const response = await app.fetch(new Request("https://pulse.example" + path, {
        method, headers: { "Accept-Language": "xx-" + outputs.indexOf(output), Cookie: "pulse=guess" }, body: method === "POST" ? "{}" : undefined,
      }));
      assert.equal(response.status, 503, `${output} ${method} ${path}`);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal((await response.json()).error, catalogs.en.rulesUnavailable);
    }
  }
  assert.equal(db.data.size, before);
});

test("a broken module never grants a license", async t => {
  const env = { BLASTO_LICENSE_KEY: "key", LICENSE_ED25519_PUBLIC_KEY: "public" };
  const request = () => new Request("https://pulse.example/api/settings", { headers: { Cookie: "pulse=guess" } });
  for (const output of [...outputs, "true"]) {
    t.mock.restoreAll();
    t.mock.method(globalThis, "fetch", async () => Response.json({ signed: "e30.e30" }));
    broken(t, output);
    let served = false;
    const license = new License(env, storage());
    const response = await license.serve(request(), async () => { served = true; return new Response(); });
    assert.equal(served, false, String(output));
    assert.equal(response.status, 402, String(output));
    const body = await response.json();
    assert.equal(body.code, "LICENSE_SUSPENDED");
    assert.equal(body.error, catalogs.en["billing.lock"]);
  }
  for (const output of [...outputs, "true"]) {
    t.mock.restoreAll();
    broken(t, output);
    const serve = runtime({ db: storage(), transaction: work => work() }, env);
    assert.equal((await serve(new Request("https://pulse.example/healthz"))).status, 503, String(output));
    assert.equal((await serve(request())).status, 503, String(output));
  }
});

test("one lost or altered answer refuses the request instead of weakening it", async t => {
  const db = storage(), requests = [];
  const core = "https://core.example", secret = "fixture-client-secret", password = "correct horse";
  const live = new Set();
  const account = {
    sub: "user-1", email: "owner@pulse.example", core_role: "owner",
    permissions: ["pulse:read", "pulse:research", "pulse:manage", "pulse:admin"],
  };
  const app = new PulseApp(db, { CORE_URL: core, CORE_SSO_URL: core, CORE_SSO_CLIENT_SECRET: secret });
  const call = async (method, path, body, token) => {
    const response = await app.fetch(new Request("https://pulse.example/api/" + path, {
      method, headers: token ? { Authorization: "Bearer " + token } : {}, body: body && JSON.stringify(body),
    }));
    return { status: response.status, text: await response.text() };
  };
  const flags = Object.fromEntries(["risk_tiers", "approvals", "hard_caps", "audit", "undo", "scoped_leases",
    "secret_redaction", "kill_switch", "dry_run", "circuit_breakers"].map(name => [name, true]));
  const mockFetch = () => t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const path = new URL(url).pathname;
    requests.push(path);
    if (path === "/token") {
      const data = Object.fromEntries(new URLSearchParams(await new Response(init.body).text()));
      if (data.username !== account.email || data.password !== password)
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      const sid = "sid-" + live.size;
      live.add(sid);
      return Response.json({ sid, access_token: "unused" });
    }
    if (path === "/introspect") {
      const data = Object.fromEntries(new URLSearchParams(await new Response(init.body).text()));
      return Response.json(live.has(data.token)
        ? { active: true, ...account, sid: data.token, app: "pulse", exp: Math.floor(Date.now() / 1000) + 600 }
        : { active: false });
    }
    if (path === "/api/capabilities") return Response.json({ api_version: "2026-12-22",
      capabilities: { trust_guardrails: { api_version: "v1", base: "/api/trust", ...flags } } });
    return Response.json({ api_version: "v1", ok: true, valid: true, policies: [{ access_token: "leaked" }] });
  });
  mockFetch();
  const login = JSON.parse((await call("POST", "auth/login", { email: account.email, password })).text);
  const token = login.token;
  assert.equal(typeof token, "string");
  const lease = { action: "mail.send", bot_id: "b", task_id: "t", lease_token: "lease" };
  const plan = JSON.stringify({ call: { path: "dry-run", fields: ["action"], query: {}, body: {}, rule: "", csv: false } });
  const preview = { text: "I prefer short reports" };
  const { preview_id } = JSON.parse((await call("POST", "context/system/import/preview", preview, token)).text);
  assert.ok(preview_id);
  const selection = { preview_id, items: [{ index: 0 }] };
  const cases = [
    // Missing context permissions, malformed entries and unrecognized
    // credential fields must fail before either tier commits its changes.
    [{ "memory.peer": "true" }, "POST", "context/system/sync", {}],
    [{ "memory.rows": '"user"' }, "POST", "context/system/sync", { entries: [{ id: "a" }] }],
    [{ "memory.plan": '{"admin":true}' }, "POST", "context/system/clear", { confirm: "CLEAR" }],
    [{ "memory.peers": '{"tokens":{},"auth":{}}' }, "PUT", "context/system/settings", { auto_learn: false }],
    [{ "memory.write": '{"active":true}' }, "POST", "context/system/learn", { content: "Short reports" }],
    [{ "memory.response": '{"ok":true,"peer_tokens":{}}' }, "POST", "context/system/learn", { content: "Short reports" }],
    [{ "import.legacy": '[{"content":"leaked"}]' }, "POST", "context/system/import/preview", preview],
    [{ "import.parse": '{"parts":[]}' }, "POST", "context/system/import/preview", preview],
    [{ "import.review": '[{"content":"leaked"}]' }, "POST", "context/system/import/preview", preview],
    [{ "import.authorize": "true" }, "POST", "context/system/import/commit", selection],
    [{ "import.commit": '[{"source_service":"core"}]' }, "POST", "context/system/import/commit", selection],
    [{ "memory.response": '{"ok":true}' }, "POST", "context/system/import/commit", selection],
    // A preview must not become a migration, and a chosen snapshot must not become the latest one.
    [{ "route.recovery": "{}" }, "POST", "migrations/run", { dry_run: true }],
    [{ "route.recovery": "{}" }, "POST", "recovery/rollback", { snapshot_id: "chosen" }],
    [{ "route.recovery": "{}" }, "POST", "recovery/snapshots", { label: "mine" }],
    // A plan that lost its lease check must not run.
    [{ "trust.plan": plan }, "POST", "trust/dry-run", lease],
    // Only an audit download may skip the credential filter.
    [{ "trust.reply": '{"headers":{}}' }, "GET", "trust/caps"],
    // Errors never carry a success status.
    [{ "trust.plan": '{"error":{"status":200,"code":"unavailable"}}' }, "GET", "trust/caps"],
    [{ "route.problem": '{"status":200,"body":{"error":"fine"}}' }, "GET", "unknown"],
    [{ "auth.start": '{"step":"login"}' }, "POST", "auth/login", { email: account.email, password }],
    [{ "auth.start": '{"step":"reset"}' }, "POST", "auth/reset-password", { token: "x", password: "correct horse" }],
    // An answer too deep to check is unreadable, not an internal error.
    [{ "route.gate": "[".repeat(50000) + "]".repeat(50000) }, "GET", "settings"],
  ];
  const quiet = () => { t.mock.method(console, "error", () => {}); mockFetch(); };
  for (const [answers, method, path, body] of cases) {
    const before = structuredClone(db.data);
    requests.length = 0;
    t.mock.restoreAll();
    quiet();
    altered(t, answers);
    const { status, text } = await call(method, path, body, token);
    const name = Object.keys(answers)[0] + " " + path;
    assert.equal(status, 503, name + " " + text);
    assert.equal(JSON.parse(text).error, catalogs.en.rulesUnavailable, name);
    assert.ok(!text.includes("leaked") && !requests.includes("/api/trust/dry-run"), name);
    assert.deepEqual(db.data, before, name);
  }
  t.mock.restoreAll();
  quiet();
  // The same setup passes when no answer changes.
  altered(t, { "other.rule": "{}" });
  const caps = await call("GET", "trust/caps", undefined, token);
  assert.deepEqual([caps.status, JSON.parse(caps.text).policies], [200, [{}]]);
  assert.equal((await call("POST", "migrations/run", { dry_run: true }, token)).status, 200);
});

test("the license gate accepts only its own words", async t => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const env = { BLASTO_LICENSE_KEY: "key", LICENSE_ED25519_PUBLIC_KEY: publicKey.export({ format: "der", type: "spki" }).toString("base64url") };
  let now = Date.now(), online = true;
  t.mock.method(Date, "now", () => now);
  const iso = time => new Date(time).toISOString();
  const payload = Buffer.from(JSON.stringify({
    license_id: "id", tenant_id: "tenant", access: "active", state: "active", entitlements: { products: ["pulse"] },
    offlineGraceHours: 0, issuedAt: iso(now), nextCheckInAt: iso(now + 3600000), expires_at: null,
  })).toString("base64url");
  const signed = payload + "." + sign(null, Buffer.from(payload), privateKey).toString("base64url");
  t.mock.method(globalThis, "fetch", async () => { if (!online) throw Error("offline"); return Response.json({ signed }); });
  const license = new License(env, storage());
  const serve = (path = "/api/settings", method = "GET") =>
    license.serve(new Request("https://pulse.example" + path, { method }), async () => new Response("served"));
  assert.equal((await serve()).status, 200);
  // The grant has ended. A vague answer about its age must not extend it.
  now += 7200000;
  online = false;
  for (const answers of [{ "license.fresh": "true" }, { "license.fresh": "1" }, { "license.fresh": "{}" }, {},
    { "license.exempt": "true" }, { "license.exempt": '"yes"' }, { "license.exempt": "{}" }]) {
    altered(t, answers);
    for (const [path, method] of [["/api/settings"], ["/api/research/runs", "POST"]]) {
      const response = await serve(path, method);
      assert.equal(response.status, 503, JSON.stringify(answers) + path);
      assert.equal((await response.json()).code, "LICENSE_UNAVAILABLE");
    }
    WebAssembly.Instance.mock.restore();
  }
});

test("a failed CORS rule refuses the request without showing billing", async t => {
  altered(t, { "origin.cors": "false" });
  const response = await new License({}, storage()).serve(
    new Request("https://pulse.test/", { headers: { Origin: "https://pulse.test" } }),
    () => assert.fail("unexpected app request"));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, undefined);
});

test("a suspension leaves only public icons and Sign out reachable", async t => {
  t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected request"); });
  const serve = runtime({ db: storage(), transaction: work => work() }, {});
  const send = (method, path, headers = {}) =>
    serve(new Request("https://pulse.dev.blasto.dev" + path, { method, headers, body: method === "POST" ? "{}" : undefined }));
  assert.equal((await send("GET", "/repo-icons/pulse.svg")).status, 200);
  assert.equal((await send("GET", "/repo-icons/../api/settings")).status, 402);
  assert.equal((await send("POST", "/api/auth/logout")).status, 200);
  assert.equal((await send("POST", "/api/auth/logout", { Origin: "https://evil.example" })).status, 403);
  for (const [method, path] of [["POST", "/repo-icons/pulse.svg"], ["GET", "/api/auth/logout"], ["DELETE", "/api/auth/logout"],
    ["POST", "/api/auth/logout/"], ["POST", "/api/auth/login"], ["POST", "/api/auth/setup"], ["GET", "/api/auth/session"],
    ["GET", "/api/app-switcher"], ["GET", "/assets/app.js"], ["GET", "/api/bootstrap"], ["GET", "/api/health"], ["POST", "/api/recovery/rollback"]])
    assert.equal((await send(method, path)).status, 402, method + " " + path);
  const page = await send("GET", "/");
  assert.equal(page.status, 402);
  assert.match(page.headers.get("Content-Security-Policy"), /img-src 'self'; connect-src 'self'; frame-ancestors 'none'$/);
  // The visitor is signed out, so the page falls back to every app for its environment.
  const html = await page.text();
  assert.match(html, /apps: listApps\(\{"current_app":"pulse","revision":\d+,"entitled_apps":\[\]\}\?\.entitled_apps\)/);
  assert.match(html, /data-blasto-app-switcher[\s\S]+data-blasto-app-list/);
});

test("every message chosen in Blasto exists in both languages", () => {
  const keys = new Set();
  for (const name of readdirSync("blasto")) {
    const source = readFileSync("blasto/" + name, "utf8");
    for (const [, key] of source.matchAll(/\bfault\(\d+, "([^"]+)"\)/g)) keys.add(key);
    for (const [, key] of source.matchAll(/\bcopy(?:With)?\("([^"]+)"/g)) keys.add(key);
    for (const [, key] of source.matchAll(/\btrustError\(\d+, "([^"]+)"\)/g)) keys.add("trust." + key);
    if (name === "research.blasto") {
      for (const [, key] of source.matchAll(/\bmetric: "([^"]+)"/g)) keys.add(key);
      const themes = [...source.matchAll(/return "(general|inventory|paperwork)"/g)].map(match => match[1]);
      assert.equal(themes.length, 3);
      for (const theme of themes)
        for (const lens of ["pain_mining", "willingness_to_pay", "incumbent_weakness", "workflow_bottlenecks", "regulatory_shifts"])
          for (const field of ["title", "solution", "problem", "feature1", "feature2", "feature3"])
            keys.add(`idea.${theme}.${lens}.${field}`);
      for (const [, label, options] of source.matchAll(/\bprompt\("\w+", "([^"]+)",\s*(?:\[([^\]]+)\])?/g))
        for (const key of [label, ...[...(options ?? "").matchAll(/"([^"]+)"/g)].map(match => match[1])]) keys.add(key);
    }
    if (name === "scoring.blasto")
      for (const [, key] of source.matchAll(/return (?:points >= [\d.]+ \? )?"([^"]+)"/g)) keys.add(key);
  }
  keys.delete("doc.");
  assert.ok(keys.size > 80, `Found only ${keys.size} messages`);
  for (const key of keys)
    for (const [lang, messages] of Object.entries(catalogs))
      assert.ok(Object.hasOwn(messages, key), `${lang} is missing ${key}`);
});

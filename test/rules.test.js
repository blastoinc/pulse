import test from "node:test";
import assert from "node:assert/strict";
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
    this.exports = {
      memory,
      _start() {
        if (output === undefined) throw new WebAssembly.RuntimeError("unreachable");
        const bytes = new TextEncoder().encode(output + "\n");
        new Uint8Array(memory.buffer).set(bytes, 64);
        new Uint32Array(memory.buffer).set([64, bytes.length], 0);
        wasi.fd_write(1, 0, 1, 16);
      },
    };
  });
}
const outputs = [undefined, "", "not json", "{", "null", "{}", "[]", "false", "1", '"yes"', '{"allowed":true}',
  '{"signed":true,"extra":1}', "!200 fine", "!abc", "!999 no"];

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
  const parsed = pack({ origin, protocol: "https:", hostname: "core.example" });
  const saved = ask("workspace.settings", {
    b: pack({ core_url: origin }), core_url: parsed, settings: pack({ core_url: origin, vibe_url: "", email_notifications: false }),
    link: pack({ origin, token: "a/b", bot_id: "bot/1" }),
  }, value => value);
  assert.deepEqual(saved.link, { origin, token: "a/b", bot_id: "bot/1" });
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
    // "true" is a valid answer only for a grant that is still fresh.
    if (output === "true") continue;
    assert.equal(served, false, String(output));
    assert.equal(response.status, 402, String(output));
    const body = await response.json();
    assert.equal(body.code, "LICENSE_SUSPENDED");
    assert.equal(body.error, catalogs.en["billing.lock"]);
  }
  t.mock.restoreAll();
  broken(t);
  const serve = runtime({ db: storage(), transaction: work => work() }, env);
  assert.equal((await serve(new Request("https://pulse.example/healthz"))).status, 503);
  assert.equal((await serve(request())).status, 503);
});

test("every message chosen in Blasto exists in both languages", () => {
  const keys = new Set();
  for (const name of readdirSync("blasto")) {
    const source = readFileSync("blasto/" + name, "utf8");
    for (const [, key] of source.matchAll(/\bfault\(\d+, "([^"]+)"\)/g)) keys.add(key);
    for (const [, key] of source.matchAll(/\bcopy(?:With)?\("([^"]+)"/g)) keys.add(key);
    for (const [, key] of source.matchAll(/\btrustError\(\d+, "([^"]+)"\)/g)) keys.add("trust." + key);
    if (name === "research.blasto") {
      for (const [, key] of source.matchAll(/\b(?:title|pain|metric|feature): "([^"]+)"/g)) keys.add(key);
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

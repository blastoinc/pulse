import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KV } from "./adapter.js";
const { PulseApp } = await import("../src/app.ts");
const { bundle } = await import("../scripts/sync-ui.js");
const { translate } = await import("../src/i18n/catalog.ts");

const base = "https://pulse.example.org";
const account = { email: "owner@example.org", password: "long-enough-password", invite_code: "TEST" };
function fixture(env = {}) {
  const db = new KV(), app = new PulseApp(db, { BLASTO_INVITE_CODES: "TEST", ...env });
  const call = async (method, path, { token, data, headers } = {}, status = 200) => {
    const response = await app.fetch(new Request(base + "/api/" + path, {
      method,
      headers: { "Content-Type": "application/json", ...headers, ...(token && { Authorization: "Bearer " + token }) },
      body: data && JSON.stringify(data),
    }));
    const text = await response.text();
    assert.equal(response.status, status, text);
    return JSON.parse(text);
  };
  return { app, db, call };
}

test("the generated kit matches the vendored files and leads the page", async () => {
  const generated = JSON.parse(readFileSync("src/blasto-ui.json", "utf8"));
  assert.deepEqual(generated, bundle());
  const { app } = fixture();
  const html = await (await app.fetch(new Request(base))).text();
  assert.ok(html.split("<head>")[1].trimStart().startsWith(generated.head.trimStart()));
  assert.ok(html.indexOf("blasto_theme_preference") < html.indexOf('<link rel="stylesheet"'));
  assert.match(html, /<html[^>]* data-module="pulse" data-blasto-module="pulse"/);
  assert.match(html, /viewport-fit=cover/);
});

test("theme falls back to this browser without Core", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const { call } = fixture();
  await call("GET", "profile/theme", {}, 401);
  const { token } = await call("POST", "auth/setup", { data: account });
  assert.deepEqual(
    (({ theme_preference, synced }) => ({ theme_preference, synced }))(await call("GET", "profile/theme", { token })),
    { theme_preference: "system", synced: false });
  const cached = await call("GET", "profile/theme", { token, headers: { Cookie: "a=1; blasto_theme_preference=dark" } });
  assert.equal(cached.theme_preference, "dark");
  const saved = await call("PUT", "profile/theme", { token, data: { theme_preference: "light" } });
  assert.equal(saved.theme_preference, "light");
  assert.equal(saved.synced, false);
  for (const lang of ["en", "es"]) {
    const bad = await call("PUT", "profile/theme",
      { token, data: { theme_preference: "sepia" }, headers: { "Accept-Language": lang } }, 400);
    assert.equal(bad.error, translate(lang, "Invalid theme"));
  }
  await call("PUT", "profile/theme", { token, data: { theme_preference: "dark" }, headers: { "X-Pulse-User": "other" } }, 401);
  await call("POST", "profile/theme", { token, data: { theme_preference: "dark" } }, 404);
  assert.equal(fetch.mock.callCount(), 0);
});

test("theme syncs through the personal Core connection and survives Core failures", async (t) => {
  const { call, db } = fixture();
  const { token } = await call("POST", "auth/setup", { data: account });
  await call("PATCH", "settings", { token, data: { core_url: "https://core.example.org", core_token: "personal-fixture" } });
  let reply = () => Response.json({ theme_preference: "dark" });
  const fetch = t.mock.method(globalThis, "fetch", async () => reply());
  const read = await call("GET", "profile/theme", { token });
  assert.equal(read.theme_preference, "dark");
  assert.equal(read.synced, true);
  assert.ok(!JSON.stringify(read).includes("personal-fixture"));
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url, "https://core.example.org/api/profile/theme");
  assert.equal(init.headers.Authorization, "Bearer personal-fixture");
  assert.equal(init.redirect, "manual");
  reply = () => Response.json({ theme_preference: "light" });
  assert.equal((await call("PUT", "profile/theme", { token, data: { theme_preference: "light" } })).synced, true);
  assert.equal(fetch.mock.calls.at(-1).arguments[1].method, "PUT");
  assert.deepEqual(JSON.parse(fetch.mock.calls.at(-1).arguments[1].body), { theme_preference: "light" });
  for (reply of [
    () => { throw new TypeError("offline"); },
    () => Response.json({}, { status: 404 }),
    () => Response.json({ theme_preference: "sepia" }),
    () => new Response("not json"),
  ]) {
    const result = await call("PUT", "profile/theme", { token, data: { theme_preference: "dark" } });
    assert.equal(result.theme_preference, "dark");
    assert.equal(result.synced, false);
  }
  assert.ok(!JSON.stringify([...db]).includes("theme_preference"));
});

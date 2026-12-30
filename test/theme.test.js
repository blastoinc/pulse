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
  const db = new KV(), app = new PulseApp(db, { BLASTO_SETUP_CODE: "TEST", BLASTO_INVITE_CODES: "TEST", ...env });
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
  assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/repo-icons/pulse.svg">'));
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

test("theme ignores leftover personal Core records", async (t) => {
  const { call, db } = fixture();
  const { token } = await call("POST", "auth/setup", { data: account });
  const user = db.list({ prefix: "user:" })[0][1];
  db.put("help-core:" + user.id, { origin: "https://core.example.org", token: "personal-fixture" });
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ theme_preference: "dark" }));
  const read = await call("GET", "profile/theme", { token });
  assert.equal(read.synced, false);
  assert.equal(fetch.mock.callCount(), 0);
  assert.ok(!JSON.stringify(read).includes("personal-fixture"));
});

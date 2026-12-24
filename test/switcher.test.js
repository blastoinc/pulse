import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KV } from "./adapter.js";
const { appSwitcher } = await import("../src/switcher.ts");
const { PulseApp } = await import("../src/app.ts");

const ids = ["command-center", "core", "vibe", "pulse", "bots", "admin"];
const names = ["Command Center", "Blasto Core", "Blasto Vibe", "Blasto Pulse", "Blasto Bots", "Blasto Admin"];
const urls = Object.fromEntries(ids.map(id => [id, "https://" + id + ".customer.test"]));
const manifest = {
  tenant_id: "one", access: "active", state: "active", instance_urls: urls,
  entitlements: { products: ["admin", "pulse", "bots", "vibe", "core", "command-center", "bots", "website"] },
};
const config = { verifiedManifest: () => manifest, PULSE_URL: "https://fallback.test" };
const operator = { core_sid: "private", permissions: ["admin:operate"] };
const listed = (session, env = config, sso = true, origin) =>
  appSwitcher(env, session, sso, origin).entitled_apps.map(app => app.id);

test("v1 switcher is canonical, unique and hashes only public fields", () => {
  const result = appSwitcher(config, operator, true);
  assert.ok(Number.isSafeInteger(result.revision) && result.revision >= 0);
  assert.deepEqual(result, {
    current_app: "pulse", revision: result.revision,
    entitled_apps: ids.map((id, i) => ({
      name: names[i], id, icon_key: id, web_url: urls[id], sso_handoff: true,
      uri_scheme: ["admin", "core"].includes(id) ? null : "blasto-" + id + "://",
    })),
  });
  assert.deepEqual(result, appSwitcher(config, { ...operator, core_sid: "other" }, true));
  assert.deepEqual(listed(operator), ids);
  assert.deepEqual(listed({}), ids);
  assert.deepEqual(listed({ product_scopes: [] }), ids);
  assert.deepEqual(listed(operator, {}), []);
});

test("configured origins win, then sibling Blasto domains, including strict opt-in loopback", () => {
  const env = { verifiedManifest: () => ({ ...manifest, instance_urls: {} }) };
  const resolve = (PULSE_URL, BLASTO_LOCAL_MODE) =>
    appSwitcher({ ...env, PULSE_URL, BLASTO_LOCAL_MODE }, operator, true).entitled_apps.find(app => app.id === "pulse")?.web_url;
  for (const value of [undefined, "", "javascript:alert(1)", "https://a.test/path", "https://a.test/..",
    "https://a.test?", "https://a.test#x", "https://u:p@a.test", "https://a.test:65536", "https://a..test",
    "https://placeholder", "https://app.invalid", "https://example.com", "http://local.test", "http://127.1",
    "http://localhost.evil.test", "http://[::1]", "https://a.test\\bad"])
    assert.equal(resolve(value, "true"), undefined, value);
  for (const value of ["http://127.0.0.1:3000", "http://localhost"]) {
    assert.equal(resolve(value), undefined);
    assert.equal(resolve(value, "true"), value);
  }
  assert.equal(resolve("https://A.test:443/"), "https://a.test");
  assert.deepEqual(listed(operator, env), []);
  assert.deepEqual(listed(operator, { ...env, ADMIN_PUBLIC_URL: urls.admin }), ["admin"]);
  const prod = appSwitcher({}, operator, true, "https://pulse.blasto.dev");
  assert.deepEqual(prod.entitled_apps.map(app => app.web_url), [
    "https://command.blasto.dev", "https://core.blasto.dev", "https://vibe.blasto.dev",
    "https://pulse.blasto.dev", "https://bots.blasto.dev", "https://admin.blasto.dev",
  ]);
  const dev = appSwitcher({ CORE_URL: "https://core.customer.test" }, operator, false, "https://pulse.dev.blasto.dev");
  assert.equal(dev.entitled_apps.find(app => app.id === "core")?.web_url, "https://core.customer.test");
  assert.equal(dev.entitled_apps.find(app => app.id === "vibe")?.web_url, "https://vibe.dev.blasto.dev");
  assert.deepEqual(dev.entitled_apps.map(app => app.id), ids);
});

test("authenticated Pulse API, account boundary and byte-identical public icons", async () => {
  const app = new PulseApp(new KV(), { ...config, BLASTO_INVITE_CODES: "TEST" });
  const get = (path, headers) => app.fetch(new Request("https://pulse.blasto.dev" + path, { headers }));
  const path = "/api/app-switcher";
  assert.equal((await get(path)).status, 401);
  const setup = await app.fetch(new Request("https://pulse.blasto.dev/api/auth/setup", {
    method: "POST", body: JSON.stringify({ email: "owner@host.test", password: "correct horse", invite_code: "TEST" }),
  }));
  const { token } = await setup.json();
  const authorization = "Bearer " + token;
  assert.equal((await get(path, { authorization, "X-Pulse-User": "another" })).status, 401);
  const response = await get(path, { authorization });
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), {
    api_version: "1", switcher: appSwitcher(config, {}, false, "https://pulse.blasto.dev"),
  });
  for (const id of ids) {
    const icon = await get("/repo-icons/" + id + ".svg");
    assert.equal(icon.headers.get("Content-Type"), "image/svg+xml");
    assert.deepEqual(Buffer.from(await icon.arrayBuffer()), readFileSync("src/repo-icons/" + id + ".svg"));
  }
  assert.equal((await get("/repo-icons/unknown.svg")).status, 404);
});

test("foreground retries failures, logout discards pending results and suspension reloads billing", async () => {
  const { runInNewContext } = await import("node:vm");
  const { switcherUI } = await import("../src/ui.switcher.ts");
  const events = {}, mark = { innerHTML: "Pulse" }, status = {};
  let respond, reloads = 0, requests = 0;
  const context = {
    document: { addEventListener() {}, removeEventListener() {} },
    $: key => key === "#switcher" ? mark : status, t: key => key, esc: String,
    addEventListener: (name, fn) => { events[name] = fn; },
    fetch: () => { requests++; return new Promise(resolve => { respond = resolve; }); },
    location: { reload() { reloads++; }, hostname: "pulse.example.org" },
  };
  const ui = runInNewContext(switcherUI + "\nswitcher", context);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  ui.reset({ id: "first" });
  respond({ status: 503 });
  await tick();
  assert.equal(status.textContent, "switcher_error");
  events.focus();
  assert.equal(requests, 2);
  ui.reset();
  respond({ status: 402 });
  await tick();
  assert.equal(reloads, 0);
  events.focus();
  assert.equal(requests, 2);
  ui.reset({ id: "next" });
  respond({ status: 402 });
  await tick();
  assert.equal(reloads, 1);
  assert.equal(mark.innerHTML, "Pulse");
});

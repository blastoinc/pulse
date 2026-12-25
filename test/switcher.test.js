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
const visible = (session, env = config, sso = true, requestUrl) =>
  appSwitcher(env, session, sso, requestUrl).entitled_apps.map(app => app.id);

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
  assert.equal(result.revision, appSwitcher(config, {}, true).revision);
  for (const permission of ["admin:read", "admin:operate", "admin:admin"]) {
    assert.deepEqual(visible({ ...operator, permissions: [permission] }), ids);
    assert.deepEqual(visible({ permissions: [permission] }), ids);
  }
  for (const permission of ["pulse:admin", "admin:operator"]) {
    assert.deepEqual(visible({ ...operator, permissions: [permission] }), ids);
  }
  assert.deepEqual(visible(operator, config, false), ids);
  assert.deepEqual(visible({ ...operator, product_scopes: ["bots", "pulse"] }), ids);
  assert.deepEqual(visible({ product_scopes: [] }), ids);
  assert.deepEqual(visible({ ...operator, tenant_id: "two" }), ids);
  assert.deepEqual(visible(operator, {}), []);
  for (const override of [{ access: "suspended_unpaid" }, { state: "expired" }, { state: "revoked" }])
    assert.deepEqual(visible(operator, { verifiedManifest: () => ({ ...manifest, ...override }) }), ids);
});

test("signed products filter every switcher address source before hashing", () => {
  const grant = products => ({ verifiedManifest: () => ({ ...manifest, entitlements: { products } }) });
  assert.deepEqual(visible(operator, grant(["pulse"])), ["pulse"]);
  assert.deepEqual(visible(operator, grant([])), []);
  assert.deepEqual(visible(operator, grant(["bots", "pulse", "unknown"])), ["pulse", "bots"]);
  assert.deepEqual(visible({}, { verifiedManifest: () => ({ entitlements: { products: ["pulse"] } }),
    CORE_URL: urls.core }, true, "https://pulse.blasto.dev/"), ["pulse"]);
  assert.notEqual(appSwitcher(grant(["pulse"]), operator, true).revision, appSwitcher(config, operator, true).revision);
  assert.deepEqual(visible({}, grant(["*"])), ids);
});

test("only configured origins survive, including strict opt-in loopback", () => {
  const env = { verifiedManifest: () => ({ ...manifest, instance_urls: {} }) };
  const resolve = (PULSE_URL, BLASTO_LOCAL_MODE) =>
    appSwitcher({ ...env, PULSE_URL, BLASTO_LOCAL_MODE }, operator, true).entitled_apps[0]?.web_url;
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
  assert.deepEqual(visible(operator, env), []);
  assert.deepEqual(visible(operator, { ...env, ADMIN_PUBLIC_URL: urls.admin }), ["admin"]);
});

test("blasto.dev hosts fall back to sibling origins after configured URLs", () => {
  const env = { verifiedManifest: () => ({ ...manifest, instance_urls: {} }) };
  const hosted = requestUrl => appSwitcher(env, operator, true, requestUrl).entitled_apps;
  assert.deepEqual(hosted("https://pulse.dev.blasto.dev/").map(app => app.web_url), [
    "https://command.dev.blasto.dev", "https://core.dev.blasto.dev", "https://vibe.dev.blasto.dev",
    "https://pulse.dev.blasto.dev", "https://bots.dev.blasto.dev", "https://admin.dev.blasto.dev",
  ]);
  assert.deepEqual(hosted("https://pulse.blasto.dev/api/app-switcher").map(app => app.id), ids);
  assert.equal(hosted("https://pulse.blasto.dev/")[0].web_url, "https://command.blasto.dev");
  assert.equal(
    appSwitcher({ ...env, VIBE_URL: "https://vibe.customer.test" }, operator, true, "https://pulse.dev.blasto.dev/")
      .entitled_apps.find(app => app.id === "vibe").web_url,
    "https://vibe.customer.test",
  );
  assert.equal(
    appSwitcher(config, operator, true, "https://pulse.dev.blasto.dev/").entitled_apps.find(app => app.id === "vibe").web_url,
    urls.vibe,
  );
  assert.deepEqual(hosted("https://host.test/").map(app => app.web_url), [
    "https://command.blasto.dev", "https://core.blasto.dev", "https://vibe.blasto.dev",
    "https://pulse.blasto.dev", "https://bots.blasto.dev", "https://admin.blasto.dev",
  ]);
  assert.deepEqual(hosted("http://localhost/").map(app => app.id), ids);
});

test("an unsafe address falls through to the next one and lookalike hosts get no siblings", () => {
  const pulse = (signed, configured, requestUrl) => appSwitcher({
    verifiedManifest: () => ({ ...manifest, instance_urls: { pulse: signed } }), PULSE_URL: configured,
  }, operator, true, requestUrl).entitled_apps.find(app => app.id === "pulse")?.web_url;
  const hosted = "https://pulse.dev.blasto.dev/";
  for (const unsafe of ["javascript:alert(1)", "https://u:p@a.test", "https://example.com", "", null, 1, ["https://a.test"]]) {
    assert.equal(pulse(unsafe, "https://configured.test", hosted), "https://configured.test");
    assert.equal(pulse(unsafe, "https://a.test/path", hosted), "https://pulse.dev.blasto.dev");
    assert.equal(pulse(unsafe, undefined), undefined);
  }
  for (const host of ["evilblasto.dev", "pulse.blasto.dev.evil.test", "blasto.dev.evil.test", "pulse.blasto.dev."])
    assert.equal(pulse(undefined, undefined, "https://" + host + "/"), undefined, host);
  assert.equal(pulse(undefined, undefined, "not a url"), undefined);
});

test("authenticated Pulse API, account boundary and byte-identical public icons", async () => {
  const app = new PulseApp(new KV(), { ...config, BLASTO_INVITE_CODES: "TEST" });
  const get = (path, headers) => app.fetch(new Request("https://host.test" + path, { headers }));
  const path = "/api/app-switcher";
  assert.equal((await get(path)).status, 401);
  const setup = await app.fetch(new Request("https://host.test/api/auth/setup", {
    method: "POST", body: JSON.stringify({ email: "owner@host.test", password: "correct horse", invite_code: "TEST" }),
  }));
  const { token } = await setup.json();
  const authorization = "Bearer " + token;
  assert.equal((await get(path, { authorization, "X-Pulse-User": "another" })).status, 401);
  const response = await get(path, { authorization });
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { api_version: "1", switcher: appSwitcher(config, {}, false, "https://host.test" + path) });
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
  const events = {}, status = {};
  const mark = {
    innerHTML: "Pulse",
    querySelector() { return { setAttribute() {}, querySelector() { return { querySelector() {} }; } }; },
  };
  let respond, reloads = 0, requests = 0;
  const context = {
    document: { addEventListener() {}, removeEventListener() {}, activeElement: null },
    $: key => key === "#switcher" ? mark : key === "#sheetApps" ? null : status,
    t: key => key, esc: value => String(value ?? ""),
    addEventListener: (name, fn) => { events[name] = fn; },
    fetch: () => { requests++; return new Promise(resolve => { respond = resolve; }); },
    location: { reload() { reloads++; }, hostname: "pulse.example.org", assign() {} },
    initialSwitcher: null,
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
  assert.match(mark.innerHTML, /app-grid/);
});

test("client hostname resolution follows dev, prod and localhost defaults", async () => {
  const { runInNewContext } = await import("node:vm");
  const { switcherUI } = await import("../src/ui.switcher.ts");
  const context = {
    document: { addEventListener() {}, removeEventListener() {} },
    $: () => ({ innerHTML: "", querySelector() { return { setAttribute() {}, querySelector() { return { querySelector() {} }; } }; } }),
    t: key => key, esc: value => String(value ?? ""),
    addEventListener() {},
    location: { hostname: "localhost", reload() {}, assign() {} },
    initialSwitcher: null,
  };
  const ui = runInNewContext(switcherUI + "\nswitcher", context);
  assert.equal(ui.switcherSuffix("pulse.dev.blasto.dev"), ".dev.blasto.dev");
  assert.equal(ui.switcherSuffix("vibe.blasto.dev"), ".blasto.dev");
  assert.equal(ui.switcherSuffix("localhost"), ".blasto.dev");
  assert.equal(ui.switcherSuffix("127.0.0.1"), ".blasto.dev");
  assert.equal(ui.switcherSuffix("evilblasto.dev"), "");
  assert.equal(ui.siblingUrl("command-center", "pulse.dev.blasto.dev"), "https://command.dev.blasto.dev");
  assert.equal(ui.siblingUrl("bots", "localhost"), "https://bots.blasto.dev");
  assert.equal(ui.siblingUrl("admin", "admin.blasto.dev"), "https://admin.blasto.dev");
  assert.equal(ui.siblingUrl("vibe", "evilblasto.dev"), "");
  context.location.hostname = "pulse.dev.blasto.dev";
  assert.equal(ui.hostedUrl({ id: "core", web_url: "https://core.blasto.dev" }), "https://core.blasto.dev");
  assert.equal(ui.hostedUrl({ id: "vibe", web_url: "https://vibe.customer.test" }), "https://vibe.customer.test");
  assert.equal(ui.hostedUrl({ id: "bots", web_url: "https://bots.dev.blasto.dev" }), "https://bots.dev.blasto.dev");
  assert.equal(ui.hostedUrl({ id: "admin" }), "https://admin.dev.blasto.dev");
});

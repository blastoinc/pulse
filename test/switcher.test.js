import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KV } from "./adapter.js";
const { appSwitcher } = await import("../src/switcher.ts");
const { PulseApp } = await import("../src/app.ts");
const { catalogs } = await import("../src/i18n/catalog.ts");
const { switcherUI } = await import("../src/ui.switcher.ts");
await import("../src/blasto-ui/blasto-ui.js"); // sets globalThis.BlastoUI
const { BlastoUI } = globalThis;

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
  assert.deepEqual(visible(operator, grant(["pulse"])), ["pulse", "admin"]);
  assert.deepEqual(visible(operator, grant(["bots", "pulse", "unknown"])), ["pulse", "bots", "admin"]);
  assert.deepEqual(visible({}, { verifiedManifest: () => ({ entitlements: { products: ["pulse"] } }),
    CORE_URL: urls.core }, true, "https://pulse.blasto.dev/"), ["pulse", "admin"]);
  assert.notEqual(appSwitcher(grant(["pulse"]), operator, true).revision, appSwitcher(config, operator, true).revision);
  assert.deepEqual(visible({}, grant(["*"])), ids);
});

test("a license that never names Admin still lists it on production and development", () => {
  const products = ["command-center", "core", "vibe", "pulse", "bots"];
  const env = { verifiedManifest: () => ({ ...manifest, instance_urls: {}, entitlements: { products } }) };
  for (const domain of ["blasto.dev", "dev.blasto.dev"]) {
    const list = extra => appSwitcher({ ...env, ...extra }, {}, true, "https://pulse." + domain + "/").entitled_apps;
    assert.deepEqual(list().map(app => app.id), ids);
    assert.equal(list().at(-1).web_url, "https://admin." + domain);
    assert.equal(list({ ADMIN_PUBLIC_URL: urls.admin }).at(-1).web_url, urls.admin);
  }
});

test("a signed-out visitor gets no server list, whatever the license says", async () => {
  for (const env of [config, {}, { verifiedManifest: () => ({ ...manifest, entitlements: { products: ["pulse"] } }) }])
    assert.deepEqual(visible(undefined, env, true, "https://pulse.blasto.dev/"), []);
  const app = new PulseApp(new KV(), config);
  const page = await (await app.fetch(new Request("https://pulse.blasto.dev/"))).text();
  assert.match(page, /const initialSwitcher = \{"current_app":"pulse","revision":\d+,"entitled_apps":\[\]\};/);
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

// Runs the page's switcher script with the real default list and a recorded kit controller.
async function client(hostname, { initialSwitcher = null, lang = "en" } = {}) {
  const { runInNewContext } = await import("node:vm");
  const events = {}, elements = {}, replies = [];
  const state = { reloads: 0, requests: 0, shown: null };
  const context = {
    document: { addEventListener() {} }, lang, initialSwitcher,
    $: key => elements[key] ??= {},
    t: key => catalogs[lang][key], esc: value => String(value ?? ""),
    addEventListener: (name, fn) => { events[name] = fn; },
    fetch: () => { state.requests++; return new Promise((resolve, reject) => replies.push({ resolve, reject })); },
    location: { reload() { state.reloads++; }, hostname, assign() {} },
    BlastoUI: {
      getDefaultApps: () => BlastoUI.getDefaultApps({ hostname, lang }),
      workspaceApps: apps => BlastoUI.workspaceApps(apps, { hostname, lang }),
      initAppSwitcher(opts) {
        state.shown = opts.apps;
        return { apps: opts.apps, update(next) { state.shown = next.apps; }, close() {} };
      },
    },
  };
  const ui = runInNewContext(switcherUI + "\nswitcher", context);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return {
    ui, events, state, status: () => elements["#switcher-status"].textContent,
    reply: async value => { replies.shift().resolve(value); await settle(); },
    fail: async () => { replies.shift().reject(new TypeError("offline")); await settle(); },
  };
}
const served = apps => ({ ok: true, status: 200, json: async () => ({ switcher: { current_app: "pulse", revision: apps.length, entitled_apps: apps } }) });
const environments = { "pulse.blasto.dev": "blasto.dev", "pulse.dev.blasto.dev": "dev.blasto.dev" };
const siblings = domain => ["command", "core", "vibe", "pulse", "bots", "admin"].map(name => "https://" + name + "." + domain);

test("signed out, 401, offline and empty lists show all six apps for the environment", async () => {
  for (const [hostname, domain] of Object.entries(environments)) for (const lang of ["en", "es"]) {
    const page = await client(hostname, { lang });
    const full = label => {
      assert.deepEqual(page.state.shown.map(app => app.id), ids, label);
      assert.deepEqual(page.state.shown.map(app => app.name), names, label);
      assert.deepEqual(page.state.shown.map(app => app.web_url), siblings(domain), label);
      assert.ok(page.state.shown.every(app => app.description === catalogs[lang]["switcher_desc_" + app.id.replace("-", "_")]), label);
    };
    full("signed out");
    const one = [{ id: "pulse", name: "Blasto Pulse", web_url: "https://pulse.customer.test" }];
    for (const [label, outcome] of [
      ["401", () => page.reply({ ok: false, status: 401 })],
      ["offline", () => page.fail()],
      ["503", () => page.reply({ ok: false, status: 503 })],
      ["empty", () => page.reply(served([]))],
    ]) {
      page.ui.reset({ id: "user" });
      await outcome();
      full(label);
      page.ui.reset();
      full(label + " then signed out");
    }
    // A single cached app never survives a failed refresh, and signing out drops the account's list.
    page.ui.reset({ id: "user" });
    await page.reply(served(one));
    page.events["entitlements-changed"]();
    await page.fail();
    full("cached app");
    page.ui.reset({ id: "user" });
    await page.reply(served([...one, { id: "bots", name: "Blasto Bots", web_url: "https://bots.customer.test" }]));
    assert.deepEqual(page.state.shown.map(app => app.web_url), ["https://pulse.customer.test", "https://bots.customer.test"]);
    page.events["entitlements-changed"]();
    await page.fail();
    assert.equal(page.state.shown.length, 2, "an outage keeps the account's own list");
    page.ui.reset();
    full("signed out again");
  }
});

test("the catalogs carry the same app descriptions as the shared kit", () => {
  for (const lang of ["en", "es"])
    for (const app of BlastoUI.getDefaultApps({ lang }))
      assert.equal(catalogs[lang]["switcher_desc_" + app.id.replace("-", "_")], app.description);
});

test("foreground retries failures, logout discards pending results and suspension reloads billing", async () => {
  const page = await client("pulse.example.org");
  page.ui.reset({ id: "first" });
  await page.reply({ status: 503 });
  assert.equal(page.status(), "Unable to load apps. Please try again.");
  page.events.focus();
  assert.equal(page.state.requests, 2);
  page.ui.reset();
  await page.reply({ status: 402 });
  assert.equal(page.state.reloads, 0);
  page.events.focus();
  assert.equal(page.state.requests, 2);
  page.ui.reset({ id: "next" });
  await page.reply({ status: 402 });
  assert.equal(page.state.reloads, 1);
});

test("Cloud uses signed origins and a workspace-only fallback for the menu and quick jump", async () => {
  const hostname = "alpha.pulse.blasto.dev";
  const instance_urls = { core: "https://alpha.core.blasto.dev", pulse: "https://" + hostname,
    admin: "https://admin.blasto.dev", bots: "https://beta.bots.blasto.dev", vibe: "https://alpha.vibe.blasto.dev" };
  const env = { verifiedManifest: () => ({ ...manifest, instance_urls, entitlements: { products: ["*"] } }) };
  const selected = appSwitcher(env, {}, true, "https://" + hostname + "/");
  assert.deepEqual(selected.entitled_apps.map(app => app.id), ["core", "vibe", "pulse"]);
  for (const lang of ["en", "es"]) {
    const page = await client(hostname, { lang });
    assert.deepEqual(page.state.shown.map(app => app.id), ["core", "pulse"]);
    const signed = await client(hostname, { initialSwitcher: selected, lang });
    assert.deepEqual(signed.state.shown.map(app => app.id), ["core", "vibe", "pulse"]);
  }
});

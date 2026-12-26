import test from "node:test";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { generateKeyPairSync, sign } from "node:crypto";
import "./adapter.js";

const { memory, postgres, postgresSslMode, sqlite } = await import("../src/adapters/storage.ts");
const { disk, s3 } = await import("../src/adapters/object-storage.ts");
const { smtp } = await import("../src/adapters/email.ts");
const { runtime } = await import("../src/runtime.ts");
const { verify } = await import("../src/licensing.ts");
await import("../src/blasto-ui/blasto-ui.js"); // sets globalThis.BlastoUI
const { getDefaultApps } = globalThis.BlastoUI;
const { PulseApp } = await import("../src/app.ts");

const [major, minor] = process.versions.node.split(".").map(Number);
test("SQLite persists, lists by literal prefix and rolls back", {
  skip: major < 22 || (major === 22 && (minor < 5 ||
    (minor < 13 && !process.execArgv.includes("--experimental-sqlite")))),
}, async t => {
  const dir = await mkdtemp(tmpdir() + "/pulse-");
  t.after(() => rm(dir, { recursive: true }));
  const path = dir + "/pulse.db";
  let store = await sqlite(path);
  store.db.put("a_b", { n: 1 });
  store.db.put("axb", {});
  assert.throws(() => store.transaction(() => {
    store.db.delete("a_b");
    throw Error();
  }));
  store.close();
  store = await sqlite(path);
  assert.deepEqual([...store.db.list({ prefix: "a_" })], [["a_b", { n: 1 }]]);
  store.close();
});

test("disk keys stay inside the root and S3 signs escaped paths", async t => {
  const dir = await mkdtemp(tmpdir() + "/pulse-");
  t.after(() => rm(dir, { recursive: true }));
  const local = await disk(dir);
  const data = new Uint8Array([1, 2]);
  await local.put("../example", data);
  assert.deepEqual([...(await local.get("../example"))], [1, 2]);
  await local.delete("../example");
  assert.equal(await local.get("../example"), undefined);
  const bucket = s3({ S3_ENDPOINT: "https://store.example", S3_ACCESS_KEY: "test",
    S3_SECRET_KEY: "example", S3_BUCKET: "files" });
  const methods = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://store.example/files/a/b%20c");
    assert.match(init.headers.Authorization, /^AWS4-HMAC-SHA256 .*Signature=[a-f0-9]{64}$/);
    methods.push(init.method);
    return new Response(data);
  });
  await bucket.put("a/b c", data);
  assert.deepEqual(await bucket.get("a/b c"), data);
  await bucket.delete("a/b c");
  assert.deepEqual(methods, ["PUT", "GET", "DELETE"]);
});

test("SMTP handles multiline replies and dot stuffing", async t => {
  let message = "";
  const server = createServer(socket => {
    socket.write("220 test\r\n");
    let buffer = "", data = false;
    socket.on("data", chunk => {
      buffer += chunk;
      while (buffer.includes("\r\n")) {
        const line = buffer.slice(0, buffer.indexOf("\r\n"));
        buffer = buffer.slice(line.length + 2);
        if (data && line !== ".") { message += line; continue; }
        if (line === "QUIT") return socket.end();
        data = line === "DATA";
        socket.write(data ? "354 send\r\n" : "250-test\r\n250 OK\r\n");
      }
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); });
  const send = smtp({ SMTP_HOST: "127.0.0.1", SMTP_PORT: String(server.address().port) });
  await send("a@example.org", "b@example.org", "Subject: test\n\n.body");
  assert.match(message, /\.\.body/);
});

test("cookie relaxation needs both HTTP loopback and local mode", async () => {
  for (const [host, mode, secure] of [
    ["localhost", "false", true], ["localhost", "true", false],
    ["x.localhost", "true", false], ["127.0.0.1", "true", false],
    ["[::1]", "true", false], ["localhost.example", "true", true],
  ]) {
    const app = new PulseApp(memory().db, { BLASTO_LOCAL_MODE: mode });
    const res = await app.fetch(new Request("http://" + host + "/api/auth/logout", { method: "POST" }));
    assert.equal(res.headers.get("set-cookie").includes("Secure"), secure);
  }
});

test("shared native and Worker gate verifies signatures, grace, lock and renewal", async t => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const env = {
    LICENSE_ED25519_PUBLIC_KEY: publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
    BLASTO_LICENSE_KEY: "example", LICENSE_TENANT_ID: "tenant", BLASTO_LOCAL_MODE: "true", BLASTO_INVITE_CODES: "TEST",
  };
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const iso = time => new Date(time).toISOString();
  function issue(state, overrides = {}) {
    const manifest = {
      license_id: "id", tenant_id: "tenant", plan: "pro",
      entitlements: { products: ["pulse"] }, offlineGraceHours: 72,
      issuedAt: iso(now), nextCheckInAt: iso(now + 3600000), expires_at: null,
      renewUrl: "https://admin.blasto.dev/billing",
      access: state === "suspended_unpaid" ? state : "active", state, ...overrides,
    };
    const payload = Buffer.from(JSON.stringify(manifest)).toString("base64url");
    const signature = sign(null, Buffer.from(payload), privateKey).toString("base64url");
    return { ok: true, api_version: "1", ...manifest, signed: payload + "." + signature };
  }
  let result = issue("active");
  const bad = issue("revoked").signed.split(".")[0] + "." + result.signed.split(".")[1];
  await assert.rejects(verify(bad, env));
  await assert.rejects(verify(issue("active", { tenant_id: "other" }).signed, env));
  await assert.rejects(verify(issue("active", { entitlements: { products: ["core"] } }).signed, env));
  await verify(issue("grace", { entitlements: { products: ["*"] } }).signed, env);
  let status = 200;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://admin.blasto.dev/api/v1/licenses/checkin");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), { license_key: "example", tenant_id: "tenant" });
    if (!result) throw Error();
    return Response.json(result, { status });
  });
  const store = memory();
  store.db.put("opp:keep", { title: "saved" });
  const serve = runtime(store, env);
  const health = () => serve(new Request("http://localhost/api/health"));
  assert.equal((await health()).status, 200);
  for (const ahead of [1, 60000, 300000, 300001]) {
    now += 60000;
    result = issue("active", { issuedAt: iso(now + ahead) });
    assert.equal((await health()).status, ahead <= 300000 ? 200 : 402);
  }
  assert.equal(store.db.get("_pulse_license"), undefined);
  result = issue("active");
  assert.equal((await health()).status, 200);
  const cached = store.db.get("_pulse_license");
  const due = now + 3600000;
  now += 3600000;
  result = { signed: bad };
  assert.equal((await health()).status, 402);
  assert.deepEqual(store.db.get("_pulse_license"), cached);
  for (status of [408, 429, 503]) {
    now += 30000;
    assert.equal((await health()).status, 200);
    assert.deepEqual(store.db.get("_pulse_license"), cached);
    const other = runtime(store, { ...env, ADMIN_PUBLIC_URL: "https://other.test",
      ADMIN: { fetch: async () => new Response(null, { status }) } });
    const unavailable = await other(new Request("http://localhost/"));
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get("Retry-After"), "30");
    assert.equal((await unavailable.json()).code, "LICENSE_UNAVAILABLE");
  }
  status = 200;
  result = null;
  now = due + 71 * 3600000;
  assert.equal((await health()).status, 200);
  now += 3600000;
  assert.equal((await health()).status, 503);
  result = issue("active", { expires_at: iso(now + 3600000) });
  assert.equal((await health()).status, 200);
  status = 402;
  result = {};
  now += 60000;
  const denied = await health();
  assert.equal(denied.status, 402);
  assert.equal((await denied.json()).code, "LICENSE_SUSPENDED");
  assert.equal(store.db.get("_pulse_license"), undefined);
  const renewUrl = "https://renew.test/subscription?a=1&b=2";
  result = { ...issue("suspended_unpaid", { renewUrl }), ok: false, code: "LICENSE_SUSPENDED" };
  now += 60000;
  assert.equal((await health()).status, 402);
  assert.equal(store.db.get("_pulse_license"), undefined);
  const suspended = await serve(new Request("http://localhost/api/app-switcher"));
  assert.equal(suspended.status, 402);
  const body = await suspended.json();
  assert.equal(body.code, "LICENSE_SUSPENDED");
  assert.equal(body.renewUrl, renewUrl);
  for (const unsafe of ["https://user:pass@renew.test/", "http://renew.test/", "invalid"]) {
    result = issue("suspended_unpaid", { renewUrl: unsafe });
    assert.equal((await (await health()).json()).renewUrl, "https://admin.blasto.dev/billing");
  }
  const icon = await serve(new Request("http://localhost/repo-icons/pulse.svg"));
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get("Content-Type"), "image/svg+xml");
  status = 200;
  for (result of [null, issue("expired"), issue("active", { expires_at: iso(now) }),
    issue("suspended_unpaid"),
    issue("revoked"), { signed: bad }, null]) {
    const res = await serve(new Request("http://localhost/api/research/runs", {
      method: "POST", headers: { Origin: "http://localhost:3000" },
    }));
    assert.equal(res.status, result ? 402 : 503);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "http://localhost:3000");
    assert.equal((await res.json()).code, result ? "LICENSE_SUSPENDED" : "LICENSE_UNAVAILABLE");
  }
  result = issue("suspended_unpaid", { renewUrl });
  for (const lang of ["en", "es"]) {
    const page = await serve(new Request("http://localhost/", { headers: { "Accept-Language": lang } }));
    const html = await page.text();
    assert.equal(page.headers.get("Content-Language"), lang);
    assert.ok(html.includes('href="https://renew.test/subscription?a=1&amp;b=2"'));
    assert.ok(html.indexOf(`<script nonce=`) < html.indexOf("<style>"), "theme snippet runs before any styles");
    const script = [...html.matchAll(/<script nonce="[^"]+">([\s\S]+?)<\/script>/g)].at(-1)[1];
    for (const theme of ["light", "dark"]) {
      const node = data => ({ dataset: data });
      const link = node({ text: "billing.renew" }), menu = node({ label: "menu" }), logout = {}, root = { lang: "en" };
      let shown;
      runInNewContext(script, {
        BlastoUI: { getDefaultApps, initNavSheet() {}, initAppSwitcher(opts) { shown = opts; } },
        document: {
          documentElement: root,
          querySelector: () => logout,
          querySelectorAll: key => key === "[data-text]" ? [link] : [menu],
        },
        localStorage: { theme, locale: lang },
        location: { hostname: "localhost", assign() {}, href: "" },
      });
      assert.equal(root.lang, lang);
      assert.equal(link.textContent, lang === "es" ? "Renovar licencia" : "Renew license");
      assert.equal(menu.ariaLabel, lang === "es" ? "Menú" : "Menu");
      assert.equal(logout.textContent, lang === "es" ? "Cerrar sesión" : "Sign out");
      assert.equal(shown.lang, lang);
      assert.equal(shown.apps.length, 6);
      assert.equal(shown.apps[5].description, lang === "es" ? "Administre licencias y facturación" : "Manage licenses and billing");
    }
  }
  result = issue("active", { instance_urls: { pulse: "https://pulse.test", bots: "https://bots.test" } });
  // Unsigned check-in fields must never expand the signed grant.
  result.entitlements.products.push("vibe");
  result.instance_urls.vibe = "https://vibe.test";
  assert.equal((await health()).status, 200);
  assert.deepEqual(store.db.get("opp:keep"), { title: "saved" });

  const post = async (path, data, token) => serve(new Request("http://localhost/api/" + path, {
    method: "POST", headers: { Origin: "http://localhost:3000",
      ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: JSON.stringify(data),
  }));
  const setup = await post("auth/setup", { email: "owner@example.org", password: "correct horse", invite_code: "TEST" });
  const { token } = await setup.json();
  assert.ok(token);
  const apps = await serve(new Request("http://localhost/api/app-switcher", {
    headers: { Authorization: "Bearer " + token },
  }));
  assert.deepEqual((await apps.json()).switcher.entitled_apps.map(app => app.web_url),
    ["https://pulse.test", "https://admin.blasto.dev"]);
  const active = result;
  let checks = 0;
  globalThis.fetch.mock.mockImplementation(async () =>
    Response.json(++checks === 1 ? active : issue("revoked")));
  const blocked = await post("research/runs", {
    industry: "Healthcare", persona: "Clinic manager", workflow: "Referrals",
  }, token);
  assert.equal(blocked.status, 402);
  assert.equal(checks, 2);
  assert.equal(store.db.list({ prefix: "run:" }).size, 0);
  assert.deepEqual(store.db.get("opp:keep"), { title: "saved" });
  const signedOut = await post("auth/logout", {}, token);
  assert.equal(signedOut.status, 200);
  assert.equal((await signedOut.json()).ok, true);

  globalThis.fetch.mock.mockImplementation(async () => { throw Error("Global fetch used"); });
  const calls = [];
  const bound = runtime(memory(), { ...env, ADMIN: { fetch: async (url, init) => {
    calls.push([url, init.method, init.redirect]);
    return Response.json(issue("active"));
  } } });
  assert.equal((await bound(new Request("http://localhost/api/health"))).status, 200);
  assert.deepEqual(calls, [["https://admin.blasto.dev/api/v1/licenses/checkin", "POST", "manual"]]);
});

test("a Free workspace without Pulse sees a mild evaluation card and keeps the switcher free of upsells", async t => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const env = {
    LICENSE_ED25519_PUBLIC_KEY: publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
    BLASTO_LICENSE_KEY: "example", LICENSE_TENANT_ID: "tenant", BLASTO_LOCAL_MODE: "true", BLASTO_INVITE_CODES: "TEST",
  };
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const iso = time => new Date(time).toISOString();
  function issue(overrides = {}) {
    const manifest = {
      license_id: "id", tenant_id: "tenant", plan: "free", is_trial: false,
      entitlements: { products: ["core", "vibe"] }, offlineGraceHours: 72,
      issuedAt: iso(now), nextCheckInAt: iso(now + 3600000), expires_at: null,
      renewUrl: "https://admin.blasto.dev/billing",
      access: "active", state: "active", ...overrides,
    };
    const payload = Buffer.from(JSON.stringify(manifest)).toString("base64url");
    const signature = sign(null, Buffer.from(payload), privateKey).toString("base64url");
    return { ok: true, api_version: "1", ...manifest, signed: payload + "." + signature };
  }
  let result = issue({ plan: "pro", entitlements: { products: ["pulse", "core", "vibe"] } });
  t.mock.method(globalThis, "fetch", async () => Response.json(result));
  const serve = runtime(memory(), env);
  const setup = await serve(new Request("http://localhost/api/auth/setup", {
    method: "POST", headers: { Origin: "http://localhost:3000" },
    body: JSON.stringify({ email: "owner@example.org", password: "correct horse", invite_code: "TEST" }),
  }));
  const cookie = setup.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  result = issue();
  now += 60000;
  await assert.rejects(verify(result.signed, env));
  const denied = await serve(new Request("http://localhost/api/health"));
  assert.equal(denied.status, 402);
  const body = await denied.json();
  assert.equal(body.code, "LICENSE_SUSPENDED");
  assert.match(body.error, /14-day free evaluation/);
  assert.doesNotMatch(body.error, /\$\d/);
  for (const lang of ["en", "es"]) {
    const page = await serve(new Request("http://localhost/", { headers: { "Accept-Language": lang, Cookie: cookie } }));
    const html = await page.text();
    assert.equal(page.status, 402);
    assert.ok(html.includes(lang === "es" ? "evaluación gratuita de 14 días" : "14-day free evaluation"));
    assert.ok(html.includes(lang === "es" ? "Iniciar evaluación de 14 días" : "Start 14-day evaluation"));
    assert.ok(html.includes(lang === "es" ? "Mejorar el plan" : "Upgrade"));
    assert.ok(html.includes(lang === "es" ? "permanece gratuito para siempre" : "stays free forever"));
    assert.doesNotMatch(html, /\$\d/);
    assert.doesNotMatch(html, /countdown|limited time|only today/i);
    const script = [...html.matchAll(/<script nonce="[^"]+">([\s\S]+?)<\/script>/g)].at(-1)[1];
    const node = data => ({ dataset: data });
    const link = node({ text: "billing.evaluate" }), menu = node({ label: "menu" }), logout = {}, root = { lang };
    let shown;
    runInNewContext(script, {
      BlastoUI: { getDefaultApps, initNavSheet() {}, initAppSwitcher(opts) { shown = opts; } },
      document: {
        documentElement: root,
        querySelector: () => logout,
        querySelectorAll: key => key === "[data-text]" ? [link] : [menu],
      },
      localStorage: { locale: lang },
      location: { hostname: "localhost", assign() {}, href: "" },
    });
    assert.deepEqual([...shown.apps.map(app => app.id)], ["core", "vibe", "admin"]);
    assert.equal(shown.apps.some(app => /upgrade|upsell|evaluate/i.test(app.name + app.id)), false);
  }
  result = issue({ plan: "trial", is_trial: true, entitlements: { products: ["pulse"] } });
  now += 60000;
  assert.equal((await serve(new Request("http://localhost/api/health"))).status, 200);
  result = issue({
    plan: "trial", is_trial: true, entitlements: { products: ["pulse"] },
    access: "suspended_unpaid", state: "expired",
  });
  now += 60000;
  const ended = await serve(new Request("http://localhost/", { headers: { "Accept-Language": "en" } }));
  const endedHtml = await ended.text();
  assert.equal(ended.status, 402);
  assert.ok(endedHtml.includes("evaluation of Pulse has ended"));
  assert.ok(endedHtml.includes("Free Vibe workspace continues uninterrupted"));
  assert.ok(endedHtml.includes('href="https://admin.blasto.dev/billing"'));
  result = issue({
    plan: "trial", is_trial: true, entitlements: { products: ["vibe"] },
    access: "suspended_unpaid", state: "expired",
    renewUrl: "https://admin.blasto.dev/billing?from=trial",
  });
  now += 60000;
  const endedWithoutPulse = await serve(new Request("http://localhost/", { headers: { "Accept-Language": "en" } }));
  const endedWithoutPulseHtml = await endedWithoutPulse.text();
  assert.equal(endedWithoutPulse.status, 402);
  assert.ok(endedWithoutPulseHtml.includes("evaluation of Pulse has ended"));
  assert.ok(endedWithoutPulseHtml.includes('href="https://admin.blasto.dev/billing?from=trial"'));
  const catalogs = (await import("../src/i18n/catalog.ts")).catalogs;
  for (const lang of ["en", "es"]) {
    for (const key of ["billing.lock", "billing.upsell", "billing.ended"]) {
      assert.match(catalogs[lang][key], lang === "es" ? /Vibe/ : /Vibe/);
      assert.doesNotMatch(catalogs[lang][key], /\$\d/);
    }
  }
});

test("PostgreSQL prefers TLS by default and honors explicit sslmode", () => {
  const url = new URL("postgres://localhost/pulse");
  assert.equal(postgresSslMode(url), "prefer");
  for (const mode of ["disable", "require", "verify-full"]) {
    url.searchParams.set("sslmode", mode);
    assert.equal(postgresSslMode(url), mode);
  }
});

test("PostgreSQL persists KV state and rejects stale writers", {
  skip: !process.env.PULSE_TEST_DATABASE_URL,
}, async () => {
  const open = () => postgres(process.env.PULSE_TEST_DATABASE_URL);
  const first = await open(), stale = await open();
  const key = "test:" + crypto.randomUUID();
  const record = { text: "Plan de revisión 'A'" };
  first.db.put(key, record);
  first.flush();
  stale.db.put(key, {});
  assert.throws(() => stale.flush(), /conflict/);
  assert.deepEqual(stale.db.get(key), record);
  stale.db.put(key, { retry: true });
  stale.flush();
  const current = await open();
  assert.deepEqual(current.db.get(key), { retry: true });
  current.db.delete(key);
  current.flush();
});

import test from "node:test";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import "./adapter.js";

const { memory, postgres, postgresSslMode, sqlite } = await import("../src/adapters/storage.ts");
const { disk, r2, s3 } = await import("../src/adapters/object-storage.ts");
const { connect } = await import("../generated/blasto/node.mjs");
const { useConnect } = await import("../generated/blasto/host.mjs");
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
  // A private server may only offer plain http.
  for (const origin of ["https://store.example", "http://storage:9000"]) {
    const bucket = s3({ S3_ENDPOINT: origin + "/", S3_ACCESS_KEY: "test", S3_SECRET_KEY: "example", S3_BUCKET: "files" });
    const saved = new Map(), methods = [];
    t.mock.method(globalThis, "fetch", async (input, init) => {
      const request = new Request(input, init), { method, headers } = request;
      const { origin: host, pathname, searchParams } = new URL(request.url), url = host + pathname;
      assert.equal(url, origin + "/files/a/b%20c");
      if (method === "DELETE") assert.match(headers.get("Authorization"), /^AWS4-HMAC-SHA256 Credential=test\/\d{8}\/us-east-1\/s3\/aws4_request, .*Signature=[a-f0-9]{64}$/);
      else {
        // A link works for one minute and holds no secret.
        assert.equal(searchParams.get("X-Amz-Expires"), "60");
        assert.match(searchParams.get("X-Amz-Credential"), /^test\/\d{8}\/us-east-1\/s3\/aws4_request$/);
        assert.match(searchParams.get("X-Amz-Signature"), /^[a-f0-9]{64}$/);
        assert.doesNotMatch(request.url, /example$|secret/);
      }
      methods.push(method);
      if (method === "PUT") saved.set(url, new Uint8Array(await request.arrayBuffer()));
      if (method === "DELETE") return saved.delete(url), new Response(null, { status: 204 });
      return saved.has(url) ? new Response(method === "GET" ? saved.get(url) : null)
        : new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
    });
    const large = new Uint8Array(17 * 1024 * 1024).map((_, i) => i * 7);
    for (const body of [data, new Uint8Array(), large]) {
      await bucket.put("a/b c", body);
      assert.ok(Buffer.from(body).equals(await bucket.get("a/b c")), body.length + " bytes");
    }
    await bucket.delete("a/b c");
    assert.equal(await bucket.get("a/b c"), undefined);
    assert.deepEqual(methods, ["PUT", "GET", "PUT", "GET", "PUT", "GET", "DELETE", "GET"]);
    await assert.rejects(bucket.get("a/../b"), /^Error: Object storage: /);
  }
  t.mock.method(globalThis, "fetch", async () => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }));
  const refused = s3({ S3_ENDPOINT: "https://store.example", S3_ACCESS_KEY: "test", S3_SECRET_KEY: "example", S3_BUCKET: "files" });
  await assert.rejects(refused.get("a"), /^Error: Object storage: the server answered with HTTP 403 AccessDenied$/);
  await assert.rejects(refused.put("a", data), /AccessDenied/);
  // A link works like a password, so no error shows it.
  t.mock.method(globalThis, "fetch", async link => { throw new TypeError("cannot reach " + link); });
  await assert.rejects(refused.get("a"), error => error.message === "Object storage: the transfer failed" && !error.cause);
  // A server that stops answering ends the transfer after 60 seconds, or later for a large file.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let waited = 0;
  const stall = signal => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
    queueMicrotask(() => { while (!signal.aborted && waited < 1000) { t.mock.timers.tick(1000); waited++; } });
  });
  t.mock.method(globalThis, "fetch", (_, { signal }) => stall(signal));
  await assert.rejects(refused.get("a"), /the transfer failed/);
  assert.equal(waited, 60);
  waited = 0;
  await assert.rejects(refused.put("a", new Uint8Array(1_000_000)), /the transfer failed/);
  assert.equal(waited, 70);
  waited = 0;
  t.mock.method(globalThis, "fetch", async (_, { signal }) =>
    ({ status: 200, headers: new Headers({ "Content-Length": "2000000" }), arrayBuffer: () => stall(signal) }));
  await assert.rejects(refused.get("a"), /the transfer failed/);
  assert.equal(waited, 80);
  t.mock.timers.reset();
});

test("R2 keeps files through its binding", async () => {
  const saved = new Map();
  const files = r2({
    async get(key) { const body = saved.get(key); return body ? new Response(body) : null; },
    async put(key, body) { saved.set(key, new Uint8Array(await new Response(body).arrayBuffer())); },
    async delete(key) { saved.delete(key); },
  });
  await assert.rejects(files.put("a", new Uint8Array(3 * 1024 * 1024)), /too large/);
  await files.put("a/b c", new Uint8Array([0, 255, 1]));
  assert.deepEqual([...saved.get("a/b c")], [0, 255, 1]);
  assert.deepEqual([...await files.get("a/b c")], [0, 255, 1]);
  await files.delete("a/b c");
  assert.equal(await files.get("a/b c"), undefined);
});

test("SMTP sends through a private relay without signing in", async t => {
  useConnect(connect);
  let message = "", signed = false;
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
        if (line.startsWith("AUTH")) signed = true;
        data = line === "DATA";
        socket.write(data ? "354 send\r\n" : "250-test\r\n250 OK\r\n");
      }
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); });
  const send = smtp({ SMTP_HOST: "127.0.0.1", SMTP_PORT: String(server.address().port) });
  const mail = { from: "a@example.org", to: "b@example.org", subject: "Investigación lista", text: "Hola.\n.fin" };
  await send(mail);
  assert.match(message, /From: "Blasto Pulse" <a@example\.org>/);
  assert.match(message, /Subject: =\?UTF-8\?B\?/);
  assert.ok(message.endsWith(Buffer.from("Hola.\n.fin").toString("base64")));
  assert.equal(signed, false);
  await assert.rejects(send({ ...mail, to: "b@example.org\r\nBcc: c@example.org" }), /^Error: SMTP: /);
  assert.throws(() => smtp({ SMTP_HOST: "mail.example.org", SMTP_USER: "pulse" }), /^Error: SMTP config$/);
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
  // A grant saved before this rule moved into Blasto must still count during an outage.
  const digest = createHash("sha256").update(JSON.stringify(["https://admin.blasto.dev", "example"])).digest();
  assert.deepEqual(cached, { binding: [...digest].join("."), signed: result.signed });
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
        BlastoUI: { getDefaultApps, workspaceApps: globalThis.BlastoUI.workspaceApps, initNavSheet() {}, initAppSwitcher(opts) { shown = opts; } },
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
  globalThis.fetch.mock.mockImplementation(async (url) => {
    try {
      if (["hn.algolia.com", "www.reddit.com", "api.github.com", "itunes.apple.com", "api.stackexchange.com", "www.federalregister.gov"].includes(new URL(String(url)).hostname))
        return new Response("{}", { status: 404 });
    } catch {}
    return Response.json(++checks === 1 ? active : issue("revoked"));
  });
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
  // A reply without a usable license refuses, and so does a redirect.
  for (const [reply, wanted] of [
    [() => new Response("not JSON"), 402], [() => Response.json([]), 402], [() => Response.json({ signed: "a.b.c" }), 402],
    [() => Response.json({ signed: 7 }), 402], [() => new Response(null, { status: 302, headers: { Location: "https://other.test/" } }), 503],
    [() => { throw Error("offline"); }, 503],
  ]) {
    const closed = runtime(memory(), { ...env, ADMIN: { fetch: async () => reply() } });
    assert.equal((await closed(new Request("http://localhost/api/health"))).status, wanted);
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

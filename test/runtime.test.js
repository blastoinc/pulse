import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import "./adapter.js";

const { memory, postgres, postgresSslMode, sqlite } = await import("../src/adapters/storage.ts");
const { disk, r2, s3 } = await import("../src/adapters/object-storage.ts");
const { connect } = await import("../generated/blasto/node.mjs");
const { useConnect } = await import("../generated/blasto/host.mjs");
const { smtp } = await import("../src/adapters/email.ts");
const { runtime } = await import("../src/runtime.ts");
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

test("the shared runtime serves without a license, ignores old settings and keeps stored records", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
  for (const env of [
    { BLASTO_SETUP_CODE: "TEST" },
    { BLASTO_SETUP_CODE: "TEST", BLASTO_LICENSE_KEY: "old", LICENSE_ED25519_PUBLIC_KEY: "old", LICENSE_TENANT_ID: "old",
      LICENSE_OFFLINE_GRACE_HOURS: "x", ADMIN_API_URL: "nonsense", BLASTO_ADMIN_URL: "https://admin.example.org",
      ADMIN: { fetch: () => assert.fail("Admin was called") } },
  ]) {
    const store = memory(), old = { binding: "1.2", signed: "a.b" };
    store.db.put("_pulse_license", old);
    const serve = runtime(store, env);
    const call = (path, body, token) => serve(new Request("https://pulse.example.org" + path, {
      method: body ? "POST" : "GET", body: body && JSON.stringify(body), headers: token ? { Authorization: "Bearer " + token } : {},
    }));
    assert.equal((await call("/api/health")).status, 200);
    assert.equal((await call("/")).status, 200);
    assert.equal((await call("/api/opportunities")).status, 401);
    const { token } = await (await call("/api/auth/setup", {
      email: "owner@example.org", password: "correct horse", setup_code: "TEST",
    })).json();
    assert.equal((await call("/api/opportunities", undefined, token)).status, 200);
    assert.deepEqual(store.db.get("_pulse_license"), old);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("local mode answers trusted pages on this computer and nobody else", async () => {
  const origin = "http://localhost:3000", url = "http://localhost:8080/api/auth/me";
  const serve = runtime(memory(), { BLASTO_LOCAL_MODE: "true" });
  const preflight = await serve(new Request(url, { method: "OPTIONS", headers: { Origin: origin } }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), origin);
  const refused = await serve(new Request(url, { headers: { Origin: origin } }));
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("Access-Control-Allow-Origin"), origin);
  assert.match(refused.headers.get("Vary"), /\bOrigin$/);
  for (const [handler, from] of [[serve, "https://evil.example"], [runtime(memory(), {}), origin]]) {
    const response = await handler(new Request(url, { headers: { Origin: from } }));
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
    const other = await handler(new Request(url, { method: "OPTIONS", headers: { Origin: from } }));
    assert.notEqual(other.status, 204);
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

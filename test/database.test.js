import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync, sign } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import { runPage } from "./adapter.js";

const { contract } = await import("./database_contract.js");
const { d1 } = await import("../src/adapters/d1.ts");
const { remote, StorageConflict, StorageFailure } = await import("../src/adapters/database.ts");
const { hyperdrive, mysql, mysqlUrl } = await import("../src/adapters/mysql.ts");
const { memory } = await import("../src/adapters/storage.ts");
const { connect } = await import("../generated/blasto/node.mjs");
const { useConnect } = await import("../generated/blasto/host.mjs");
const { hosted } = await import("../src/runtime.ts");
const { PulseApp } = await import("../src/app.ts");
const { configureNode, configureWorker } = await import("../scripts/setup.js");

function fakeD1() {
  const sql = new DatabaseSync(":memory:");
  const run = ({ text, args }) => ({ results: sql.prepare(text).all(...args) });
  const statement = (text, args = []) => ({
    text, args,
    bind: (...values) => statement(text, values),
    all: async () => run({ text, args }),
    first: async () => run({ text, args }).results[0] ?? null,
  });
  return {
    prepare: text => statement(text),
    async batch(statements) {
      for (const { args } of statements) assert.ok(args.length <= 100, "D1 parameter limit");
      sql.exec("BEGIN");
      try {
        const results = statements.map(run);
        sql.exec("COMMIT");
        return results;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

test("D1 persists KV state and rejects stale writers", async () => {
  const db = fakeD1();
  await contract(() => remote(d1(db)));
});

test("MySQL persists KV state over plain and TLS connections", {
  skip: !process.env.PULSE_TEST_MYSQL_URL,
}, async () => {
  useConnect(connect);
  const url = new URL(process.env.PULSE_TEST_MYSQL_URL);
  await contract(() => remote(mysql(mysqlUrl(url.href))));
  url.searchParams.set("sslmode", "require");
  await contract(() => remote(mysql(mysqlUrl(url.href))));
  // The test server uses a self-signed certificate.
  url.searchParams.delete("sslmode");
  await assert.rejects(remote(mysql(mysqlUrl(url.href))), StorageFailure);
});

test("MySQL saves copies that are larger than one call", {
  skip: !process.env.PULSE_TEST_MYSQL_URL,
}, async () => {
  useConnect(connect);
  const database = mysql(mysqlUrl(process.env.PULSE_TEST_MYSQL_URL));
  const prefix = "large:" + crypto.randomUUID() + ":";
  const text = "\\\"'😀\t".repeat(250000);
  const rows = [...Array(700)].map((_, i) => [prefix + "n" + i, JSON.stringify({ i })]);
  const gone = [prefix + "gone", "1"];
  const before = await database.load();
  await database.save(before.revision, [gone], []);
  await database.save(before.revision + 1, [[prefix + "text", text], ...rows], [gone[0]]);
  // A writer with an old copy must not change anything, however much it saves.
  await assert.rejects(database.save(before.revision + 1, [[prefix + "text", text + "!"]], []), StorageConflict);
  const after = await database.load();
  assert.equal(after.revision, before.revision + 2);
  const mine = new Map(after.rows.filter(([key]) => key.startsWith(prefix)));
  assert.equal(mine.size, 701);
  assert.ok(mine.get(prefix + "text") === text);
  await database.save(after.revision, [], [...mine.keys()]);
  assert.ok((await database.load()).rows.every(([key]) => !key.startsWith(prefix)));
});

test("MySQL connections verify TLS by default and reject other databases", () => {
  const url = "mysql://pulse:p%40ss@db.example.org/pulse";
  const address = mode => ({ MYSQL_URL: url + "?ssl-mode=" + mode });
  assert.deepEqual(mysqlUrl(url), address("VERIFY_IDENTITY"));
  assert.deepEqual(mysqlUrl(url + "?sslmode=verify-full"), address("VERIFY_IDENTITY"));
  assert.deepEqual(mysqlUrl(url + "?sslmode=require"), address("REQUIRED"));
  assert.deepEqual(mysqlUrl(url + "?sslmode=disable"), address("DISABLED"));
  for (const bad of ["", "postgres://localhost/pulse", "mysql://localhost", url + "?sslmode=prefer"])
    assert.throws(() => mysqlUrl(bad), StorageFailure);
  assert.throws(() => hyperdrive({ connectionString: "postgresql://localhost/pulse" }), StorageFailure);
});

function licensed(t) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const iso = time => new Date(time).toISOString();
  t.mock.method(globalThis, "fetch", async () => {
    const now = Date.now();
    const payload = Buffer.from(JSON.stringify({
      license_id: "id", tenant_id: "tenant", entitlements: { products: ["pulse"] }, offlineGraceHours: 72,
      issuedAt: iso(now), nextCheckInAt: iso(now + 3600000), expires_at: null, access: "active", state: "active",
    })).toString("base64url");
    return Response.json({
      signed: payload + "." + sign(null, Buffer.from(payload), privateKey).toString("base64url"),
    });
  });
  return {
    LICENSE_ED25519_PUBLIC_KEY: publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
    BLASTO_LICENSE_KEY: "example", BLASTO_INVITE_CODES: "TEST", STORAGE_BACKEND: "d1",
  };
}

test("hosted requests are stored before responding and recover from conflicts and outages", async t => {
  t.mock.method(console, "error", () => {});
  const env = licensed(t), db = fakeD1();
  const open = () => remote(d1(db));
  const caller = serve => async (path, { token, body, method = body ? "POST" : "GET", lang = "en" } = {}) => {
    const response = await serve(new Request("https://pulse.example.org" + path, {
      method, body: body && JSON.stringify(body),
      headers: { "Accept-Language": lang, ...(token ? { Authorization: "Bearer " + token } : {}) },
    }));
    return { status: response.status, ...await response.json() };
  };
  const first = caller(hosted(open, env)), second = caller(hosted(open, env));

  const guest = await first("/api/auth/me");
  assert.equal(guest.status, 401);
  assert.equal(guest.database.backend, "d1");
  assert.deepEqual(guest.database.options.map(option => [option.id, option.recommended]),
    [["hyperdrive", true], ["d1", false]]);
  const { token } = await first("/api/auth/setup", {
    body: { email: "owner@example.org", password: "correct horse", invite_code: "TEST" },
  });
  assert.equal((await second("/api/auth/me", { token })).user.email, "owner@example.org");
  assert.equal((await second("/api/auth/me")).database, undefined);
  assert.equal((await second("/api/setup/walkthrough", { token })).database.backend, "d1");

  const change = { token, method: "PATCH", body: { email_notifications: true }, lang: "es" };
  const conflict = await first("/api/settings", change);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.code, "STORAGE_CONFLICT");
  assert.match(conflict.error, /Los datos cambiaron/);
  assert.equal((await first("/api/settings", { token })).settings.email_notifications, false);
  assert.equal((await first("/api/settings", change)).status, 200);

  const outage = t.mock.method(db, "batch", async () => { throw Error("offline"); });
  const failed = await first("/api/settings", { ...change, body: { email_notifications: false } });
  assert.equal(failed.status, 503);
  assert.equal(failed.code, "STORAGE_UNAVAILABLE");
  assert.equal((await first("/healthz")).ok, true);
  outage.mock.restore();
  assert.equal((await first("/api/settings", { token })).settings.email_notifications, true);
});

test("setup configures each Worker database and preserves other settings", () => {
  const source = readFileSync("wrangler.jsonc", "utf8");
  const parse = text => {
    const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", text);
    assert.equal(error, undefined);
    return config;
  };
  const original = parse(source);
  assert.equal(original.main, "src/index.ts");
  assert.equal(original.vars, undefined);

  const id = "0".repeat(32), uuid = "00000000-0000-0000-0000-000000000000";
  const text = configureWorker(source, "hyperdrive", id);
  const hyperdrive = parse(text);
  assert.equal(hyperdrive.main, "src/hyperdrive.ts");
  assert.deepEqual(hyperdrive.vars, { STORAGE_BACKEND: "hyperdrive" });
  assert.deepEqual(hyperdrive.hyperdrive, [{ binding: "HYPERDRIVE", id }]);
  assert.deepEqual(hyperdrive.compatibility_flags, ["global_fetch_strictly_public", "fetch_redirect_error", "nodejs_compat"]);
  assert.deepEqual(hyperdrive.durable_objects, original.durable_objects);
  assert.deepEqual(hyperdrive.migrations, original.migrations);
  assert.match(text, /send_email/);
  assert.equal(configureWorker(text, "hyperdrive", id), text);

  const d1Config = parse(configureWorker(text, "d1", uuid));
  assert.equal(d1Config.main, "src/index.ts");
  assert.equal(d1Config.vars.STORAGE_BACKEND, "d1");
  assert.deepEqual(d1Config.d1_databases,
    [{ binding: "DB", database_name: "blasto-pulse", database_id: uuid }]);

  const custom = parse(configureWorker(`{
    // keep
    "name": "x", "compatibility_flags": ["other"], "vars": { "CORE_URL": "https://core.example.org" },
    "hyperdrive": [{ "binding": "REPORTS", "id": "1" }, { "binding": "HYPERDRIVE", "id": "2" }],
  }`, "hyperdrive", id));
  assert.deepEqual(custom.compatibility_flags, ["other", "nodejs_compat"]);
  assert.equal(custom.vars.CORE_URL, "https://core.example.org");
  assert.deepEqual(custom.hyperdrive, [{ binding: "REPORTS", id: "1" }, { binding: "HYPERDRIVE", id }]);
});

test("setup selects direct MySQL for self-hosted servers", () => {
  assert.equal(configureNode("A=1\nSTORAGE_BACKEND=sqlite\nB=2\n"), "A=1\nSTORAGE_BACKEND=mysql\nB=2\n");
  assert.equal(configureNode("A=1"), "A=1\nSTORAGE_BACKEND=mysql\n");
});

test("owner setup hides database choices in each language and theme", async () => {
  const app = new PulseApp(memory().db);
  const base = "https://pulse.example.org";
  const html = await (await app.fetch(new Request(base))).text();
  const elements = {};
  const context = {
    window: { addEventListener() {} },
    navigator: { languages: ["en"], language: "en" },
    sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    localStorage: { theme: "light" },
    location: { hash: "", search: "" },
    scrollTo() {},
    document: {
      getElementById() { return null; },
      querySelector: key => (elements[key] ??= { value: "" }),
      documentElement: { classList: { toggle() {} } },
    },
    fetch: (path, options) => app.fetch(new Request(base + path, options)),
  };
  await runPage(html, context);
  for (const dark of [true, false]) {
    context.BlastoUI.setPreference(dark ? "dark" : "light");
    for (const lang of ["en", "es"]) {
      await elements["#language"].onchange({ target: { value: lang } });
      const page = elements.main.innerHTML;
      assert.match(page, lang === "es" ? /Crear cuenta de propietario/ : /Create owner account/);
      assert.doesNotMatch(page, /Hyperdrive|D1|STORAGE_BACKEND|DATABASE_URL|npm run/);
    }
  }
});

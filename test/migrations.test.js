import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { KV, runPage } from "./adapter.js";
const { MigrationEngine, migrations } = await import("../src/migrations.ts");
const { PulseApp } = await import("../src/app.ts");
const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (url, init) => {
  try {
    if (["hn.algolia.com", "www.reddit.com", "api.github.com", "itunes.apple.com", "api.stackexchange.com", "www.federalregister.gov"].includes(new URL(String(url)).hostname))
      return new Response("{}", { status: 404 });
  } catch {}
  return nativeFetch(url, init);
};
const digest = (text) => createHash("sha256").update(text).digest("hex");
const lock = "migration_locks:system";
const rows = (db, prefix) => db.list({ prefix }).map(([, v]) => v);

test("preview is read-only, expansion preserves explicit values and reruns are idempotent", async () => {
  const db = new KV(),
    engine = new MigrationEngine(db);
  db.put("settings:a", { custom: true });
  db.put("share:x:b", { role: "editor" });
  const before = [...db];
  assert.deepEqual((await engine.run(true)).versions, [1, 2, 3, 4]);
  assert.deepEqual([...db], before);
  await engine.run();
  assert.deepEqual(db.get("settings:a"), {
    custom: true,
    email_notifications: false,
  });
  assert.equal(db.get("share:x:b").role, "editor");
  const status = await engine.status();
  assert.equal(status.migration_status, "current");
  assert.deepEqual(
    status.applied.map((x) => x.checksum),
    migrations.map((step) => digest(JSON.stringify(step))),
  );
  assert.deepEqual((await engine.run()).versions, []);
  assert.equal(engine.list().length, 1);
  assert.equal(engine.list()[0].schema_version, 0);
  await engine.rollback();
  assert.deepEqual(db.get("settings:a"), { custom: true });
  assert.equal(engine.health().schema_version, 0);
});

test("concurrent, stale and superseded leases", async () => {
  const db = new KV(),
    a = new MigrationEngine(db),
    b = new MigrationEngine(db);
  const run = a.run();
  await assert.rejects(b.run(), { status: 409 });
  await run;
  db.put(lock, { owner: "expired", expires_at: 0 });
  await b.run();
  assert.ok(!db.has(lock));
  const pending = a.snapshot("test");
  db.put(lock, { owner: "replacement", expires_at: Date.now() + 5000 });
  await assert.rejects(pending, { status: 409 });
  assert.equal(db.get(lock).owner, "replacement");
  assert.equal(b.list().length, 1);
});

test("failed writes undo the entire batch and restore pre-migration state", async () => {
  const db = new KV(),
    engine = new MigrationEngine(db);
  db.put("settings:a", { custom: 42 });
  const put = db.put.bind(db);
  db.put = (key, v) => {
    if (key === "schema_migrations:2") {
      db.put = put;
      throw new Error("disk error");
    }
    put(key, v);
  };
  await assert.rejects(engine.run(), /disk error/);
  assert.equal(engine.safe, true);
  assert.deepEqual(db.get("settings:a"), { custom: 42 });
  assert.equal(engine.health().schema_version, 0);
  assert.ok(
    rows(db, "recovery_events:").some((e) => e.kind === "automatic_rollback"),
  );
  assert.ok(!db.has(lock));
  await engine.run();
  assert.equal(engine.safe, false);
});

test("checksum drift blocks previews and boot recovers without erasing post-setup data", async () => {
  const db = new KV(),
    engine = new MigrationEngine(db);
  await engine.boot();
  db.put("opp:1", { title: "keep" });
  db.put("schema_migrations:1", {
    ...db.get("schema_migrations:1"),
    checksum: "changed",
  });
  assert.equal((await engine.status()).migration_status, "checksum_mismatch");
  await assert.rejects(engine.run(true), /checksum/);
  assert.equal(engine.safe, false);
  await new MigrationEngine(db).boot();
  assert.equal(engine.safe, true);
  assert.equal(engine.health().watchdog.crashes, 1);
  assert.equal(db.get("opp:1").title, "keep");
  await engine.boot();
  assert.equal(engine.safe, true);
  await engine.run();
  assert.equal(engine.safe, false);
});

test("large snapshots round trip, corrupt snapshots never partially restore", async () => {
  const db = new KV(),
    engine = new MigrationEngine(db);
  await engine.boot();
  const text = "🌊".repeat(60000);
  db.put("sheet:a", { text });
  db.put("session:x", { secret: "do-not-back-up" });
  const snap = await engine.snapshot("Large");
  db.delete("sheet:a");
  db.delete("session:x");
  await engine.rollback(snap.id);
  assert.equal(db.get("sheet:a").text, text);
  assert.ok(!db.has("session:x"));
  db.put("snapshot_parts:" + snap.id + ":1", "broken");
  db.put("sheet:a", { text: "current" });
  await assert.rejects(engine.rollback(), { status: 409 });
  assert.deepEqual(db.get("sheet:a"), { text: "current" });
  for (let i = 0; i < 3; i++) await engine.report();
  assert.ok(engine.safe);
  assert.equal(db.get("sheet:a").text, "current");
  assert.ok(
    rows(db, "recovery_events:").some((e) => e.kind === "restore_failed"),
  );
});

test("watchdog ignores old crashes and detects interrupted boots across restarts", async () => {
  const db = new KV(),
    engine = new MigrationEngine(db);
  await engine.boot();
  db.put("run:x", { source: "offline" });
  await engine.snapshot("working");
  db.delete("run:x");
  db.put("watchdog", [Date.now() - 301000]);
  for (let i = 1; i <= 3; i++) {
    db.put("boot_pending", true);
    await new MigrationEngine(db).boot();
    assert.equal(engine.health().watchdog.crashes, i);
    assert.equal(engine.safe, i === 3);
  }
  assert.deepEqual(db.get("run:x"), { source: "offline" });
});

const base = "https://pulse.blasto.dev";
async function fixture() {
  const db = new KV(),
    app = new PulseApp(db, { BLASTO_SETUP_CODE: "TEST", BLASTO_INVITE_CODES: "TEST" });
  async function call(
    path,
    body,
    token,
    status = 200,
    headers = {},
    method = body ? "POST" : "GET",
  ) {
    const res = await app.fetch(
      new Request(base + "/api/" + path, {
        method,
        body: body && JSON.stringify(body),
        headers: {
          ...headers,
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
      }),
    );
    const data = await res.json();
    assert.equal(res.status, status, path + " " + data.error);
    return data;
  }
  const account = { invite_code: "TEST", email: "owner@example.org", password: "example password" };
  const { token } = await call("auth/setup", account);
  return { app, db, call, token, account };
}

test("v1 health, dated API, owner authorization and shared workspace boundaries after restore", async () => {
  const { call, token, account, db } = await fixture();
  assert.equal((await call("health")).api_version, "1");
  const health = await call("health", null, null, 200, {
    "X-API-Version": "2026-12-22",
  });
  assert.equal(health.api_version, "2026-12-22");
  assert.deepEqual(health.capabilities, [
    "versioned_migrations",
    "crash_recovery_rollback",
  ]);
  const email = "member@example.org",
    member = (await call("auth/register", { ...account, email })).token;
  for (const [path, body] of [
    ["migrations/status"],
    ["migrations/run", {}],
    ["recovery/snapshots"],
    ["recovery/snapshots", {}],
    ["recovery/rollback", {}],
    ["recovery/crash-report", {}],
  ]) {
    await call(path, body, null, 401);
    await call(path, body, member, 403);
  }
  await call("migrations/run", { dry_run: "yes" }, token, 400);
  await call("recovery/rollback", { snapshot_id: "missing" }, token, 404);
  await call("recovery/rollback", {}, token, 403, {
    origin: "https://example.org",
  });
  assert.equal(
    (await call("migrations/status", null, token)).api_version,
    health.api_version,
  );
  assert.equal(
    (await call("migrations/run", { dry_run: true }, token)).dry_run,
    true,
  );
  const {
    opportunities: [o],
  } = await call(
    "research/runs",
    {
      industry: "Healthcare",
      persona: "Clinic manager",
      workflow: "Referrals",
    },
    token,
    201,
  );
  const path = "projects/" + o.id + "/shares";
  await call(path, { email }, token);
  const { snapshot } = await call(
    "recovery/snapshots",
    { label: "Shared viewer" },
    token,
  );
  await call(path, { email, role: "editor" }, token);
  await call("recovery/snapshots", {}, token);
  const list = await call("recovery/snapshots", null, token);
  assert.equal(list.snapshots.filter((s) => s.is_last_known_good).length, 1);
  assert.doesNotMatch(
    JSON.stringify(list),
    /state_json|example.org|password|session:/,
  );
  assert.doesNotMatch(
    db.get("system_snapshots:" + snapshot.id).state_json,
    /session:|user:|reset:/,
  );
  await call("recovery/rollback", { snapshot_id: snapshot.id }, token);
  assert.equal(
    (await call("opportunities", null, member)).opportunities.length,
    1,
  );
  await call("opportunities/" + o.id, {}, member, 403, {}, "PATCH");
  assert.equal((await call("research/runs", null, member)).runs.length, 0);
  assert.equal(
    (await call("research/runs", null, token)).runs[0].source,
    "offline",
  );
});

test("crash reports restore latest snapshot and pause writes until recovery", async () => {
  const { call, token } = await fixture();
  await call("recovery/snapshots", {}, token);
  await call(
    "settings",
    { email_notifications: true },
    token,
    200,
    {},
    "PATCH",
  );
  for (let i = 1; i <= 3; i++) {
    const data = await call("recovery/crash-report", {}, token);
    assert.equal(data.rollback_triggered, i === 3);
    assert.equal(data.safe_mode, i === 3);
  }
  assert.equal(
    (await call("settings", null, token)).settings.email_notifications,
    false,
  );
  await call("settings", {}, token, 503, {}, "PATCH");
  // A personal Core preference does not write to the recovering workspace.
  const theme = await call("profile/theme", { theme_preference: "dark" }, token, 200, {}, "PUT");
  assert.equal(theme.theme_preference, "dark");
  assert.equal(theme.synced, false);
  await call("profile/theme/other", { theme_preference: "dark" }, token, 503, {}, "PUT");
  await call("recovery/snapshots", {}, token, 409);
  assert.equal((await call("recovery/rollback", {}, token)).safe_mode, false);
  await call("settings", {}, token, 200, {}, "PATCH");
});

for (const theme of ["light", "dark"])
  test("settings hide recovery and database controls in " + theme + " mode", async () => {
    const { app, token } = await fixture();
    const html = await (await app.fetch(new Request(base))).text();
    const elements = {},
      querySelector = (k) => (elements[k] ??= { value: "" });
    const context = {
      document: {
        querySelector,
        documentElement: {},
      },
      location: { hash: "" },
      localStorage: { "blasto.theme_preference": theme },
      scrollTo() {},
      clearTimeout() {},
      setTimeout() {},
      fetch: (path, opts) =>
        app.fetch(
          new Request(base + path, {
            ...opts,
            headers: { Authorization: "Bearer " + token },
          }),
        ),
    };
    await runPage(html, context);
    assert.equal(context.document.documentElement["data-theme"], theme);
    await context.page(2);
    assert.doesNotMatch(elements.main.innerHTML, /System Health|Recovery|Database|Hyperdrive|Manual snapshot|Migrations/);
    assert.match(elements.main.innerHTML, /The setup checklist is in Blasto Core/);
  });

test("snapshot write failure keeps newer workspace data and pauses writes", async () => {
  const db = new KV(),
    engine = new MigrationEngine(db);
  db.put("settings:a", { custom: "old" });
  await engine.snapshot("old");
  db.put("settings:a", { custom: "new" });
  const put = db.put.bind(db);
  db.put = (key, value) => {
    if (key.startsWith("system_snapshots:")) {
      db.put = put;
      throw new Error("quota");
    }
    put(key, value);
  };
  await assert.rejects(engine.run(), { status: 503 });
  assert.equal(engine.safe, true);
  assert.deepEqual(db.get("settings:a"), { custom: "new" });
  assert.equal(engine.health().schema_version, 0);
});

test("restoring older shares cannot reinstate editor access or revoked grants", async () => {
  const db = new KV(),
    engine = new MigrationEngine(db);
  await engine.boot();
  db.put("share:p:a", { role: "editor" });
  db.put("share:p:b", { role: "viewer" });
  await engine.snapshot("shared");
  db.put("share:p:a", { role: "viewer" });
  db.delete("share:p:b");
  await engine.rollback();
  assert.equal(db.get("share:p:a").role, "viewer");
  assert.ok(!db.has("share:p:b"));
});

test("explicit rollback makes the selected snapshot the watchdog target", async () => {
  const db = new KV(),
    engine = new MigrationEngine(db);
  await engine.boot();
  db.put("settings:a", { email_notifications: true });
  const original = await engine.snapshot("original");
  db.put("settings:a", { email_notifications: false });
  await engine.snapshot("newer");
  await engine.rollback(original.id);
  assert.equal(engine.health().last_known_good_snapshot, original.id);
  assert.deepEqual(
    engine.list().filter((s) => s.is_last_known_good),
    [original],
  );
});

test("worker-style synchronous transaction groups all steps and snapshot precedes migration", async () => {
  const db = new KV(),
    commits = [];
  const app = new PulseApp(db, {}, (work) => {
    work();
    commits.push({
      snapshots: rows(db, "system_snapshots:").length,
      applied: rows(db, "schema_migrations:").length,
    });
  });
  const health = await (
    await app.fetch(new Request(base + "/api/health"))
  ).json();
  assert.equal(health.schema_version, 4);
  assert.deepEqual(commits, [
    { snapshots: 1, applied: 0 },
    { snapshots: 1, applied: 4 },
  ]);
});

test("cleanup drops leftover settings fields and help-core records", async () => {
  const db = new KV(),
    engine = new MigrationEngine(db);
  db.put("settings:a", {
    email_notifications: true,
    core_url: "https://core.example.org",
    vibe_url: "https://vibe.example.org",
    external_sources_enabled: false,
    external_sources: { hacker_news: false, reddit: false, github: false, app_store: false },
  });
  db.put("help-core:u1", { origin: "https://core.example.org", token: "secret", bot_id: "bot/1" });
  await engine.run();
  assert.deepEqual(db.get("settings:a"), { email_notifications: true });
  assert.equal(db.has("help-core:u1"), false);
  assert.deepEqual((await engine.run()).versions, []);
  assert.deepEqual(db.get("settings:a"), { email_notifications: true });
  assert.equal(db.has("help-core:u1"), false);
});

test("invalid legacy input is caught in preview without side effects", async () => {
  const db = new KV(),
    engine = new MigrationEngine(db);
  db.put("settings:invalid", "invalid");
  const before = [...db];
  await assert.rejects(engine.run(true), /Invalid migration input/);
  assert.deepEqual([...db], before);
});

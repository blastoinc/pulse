import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KV } from "./adapter.js";
const { PulseApp } = await import("../src/app.ts");

const root = "https://pulse.blasto.dev/api/";
const scopePath = root + "context/system";
const version = "2026-12-22";
const spec = JSON.parse(readFileSync("spec/service.blastospec", "utf8"));
const contract = spec.provides.find(p => p.id === "pulse.context.v1");
const legacy = {
  id: "unscoped", category: "interest", content: "Referral workflows", source_service: "vibe",
  source_ref: "vibe:7", confidence: 0.8, pinned: false, active: true, version: 1,
  updated_at: "2026-01-01T00:00:00Z",
};
const company = { ...legacy, scope: "global", category: "convention", content: "Use UTC" };

function client(app, token) {
  return async (path = "", method = "GET", body, status = 200, headers = {}) => {
    const auth = token ? { Authorization: "Bearer " + token } : {};
    const res = await app.fetch(new Request(scopePath + path, {
      method, body: JSON.stringify(body), headers: { ...auth, ...headers },
    }));
    assert.equal(res.status, status, method + " " + path);
    if (res.headers.get("content-type")?.startsWith("text/markdown")) return res.text();
    const value = await res.json();
    assert.equal(value.api_version, version);
    assert.equal(value.ok, status === 200);
    for (const key of value.ok ? contract.envelope.success_fields : contract.envelope.error_fields)
      assert.ok(Object.hasOwn(value, key), method + " " + path + " lacks " + key);
    return value;
  };
}

async function fixture() {
  const db = new KV(), env = { BLASTO_SETUP_CODE: "TEST", BLASTO_INVITE_CODES: "TEST" };
  const app = new PulseApp(db, env);
  async function account(role, fields) {
    const email = role + "@example.org";
    const res = await app.fetch(new Request(root + "auth/" + (role === "owner" ? "setup" : "register"), {
      method: "POST", body: JSON.stringify({ email, password: "local test password", invite_code: "TEST" }),
    }));
    assert.equal(res.status, 200);
    const { token, user } = await res.json();
    db.put("user:" + email, { ...db.get("user:" + email), role, ...fields });
    return { api: client(app, token), id: user.id, workspace_id: user.workspace_id, token };
  }
  return { app, db, env, account, owner: await account("owner") };
}

test("context is private, same-origin and versioned independently of the original Pulse API", async () => {
  const { app, owner } = await fixture();
  // Each context route belongs to this contract alone.
  const others = spec.provides.filter(p => p !== contract).flatMap(p => p.endpoints);
  assert.deepEqual(others.filter(e => e.path.startsWith("/api/context/")), []);
  assert.equal(contract.endpoints.length, 12);
  assert.equal(contract.api_version, version);
  const visitor = client(app);
  await visitor("", "GET", undefined, 401);
  await visitor("/learn", "POST", legacy, 401);
  await visitor("/sync", "POST", {}, 401);
  await owner.api("/learn", "POST", legacy, 403, { Origin: "https://other.invalid" });
  await owner.api("", "GET", undefined, 401, { "X-Pulse-User": "someone-else" });
  const discovery = await (await app.fetch(new Request(root + "capabilities"))).json();
  assert.equal(discovery.api_version, "1");
  const start = await owner.api();
  assert.equal(start.scope, "user");
  assert.equal(start.can_edit_global, true);
  assert.equal(start.auto_learn, true);
  assert.equal(start.global_auto_learn, false);
  assert.equal(start.clear_epoch, 0);
  assert.equal(start.global_clear_epoch, 0);
  assert.deepEqual(start.entries, []);
  assert.deepEqual(start.capabilities, contract.capabilities);
  for (const name of ["system_context", "context_global", "memory_clear", "memory_export", "memory_import", "clear_epoch"]) {
    assert.ok(start.capabilities.includes(name), name);
    assert.equal(discovery.capabilities[name], true);
  }
  for (const name of ["learn", "settings", "sync", "clear", "export", "import", "global"])
    await owner.api("/" + name, "PATCH", { active: true }, 404);
  await owner.api("/import/preview", "POST", {}, 400);
  await owner.api("/import/commit", "POST", {}, 404);
});

test("a shared workspace never shares personal entries, even with its owner", async () => {
  const { account, owner, db, env } = await fixture();
  const member = await account("member", { workspace_id: owner.workspace_id });
  const viewer = await account("viewer");
  await owner.api("/sync", "POST", { source_service: "core", entries: [legacy] });
  await owner.api("/learn", "POST", {
    scope: "global", required: true, entry: { ...company, org_id: "spoofed", updated_by: "spoofed" },
  });
  const reloaded = client(new PulseApp(db, env), owner.token);
  const [personal] = (await reloaded()).entries;
  assert.equal(personal.scope, "user");
  assert.equal(personal.clear_epoch, 0);
  assert.equal(personal.status, "approved");
  const [shared] = (await reloaded("?scope=global")).entries;
  assert.equal(shared.org_id, "default");
  assert.equal(shared.updated_by, owner.id);
  assert.equal(shared.required, true);
  assert.equal(shared.id, personal.id);
  assert.equal((await reloaded("?scope=all")).entries.length, 2);
  for (const { api } of [member, viewer]) {
    assert.deepEqual((await api("?user_ref=" + owner.id)).entries, []);
    const all = await api("?scope=all");
    assert.equal(all.can_edit_global, false);
    assert.deepEqual(all.entries.map(e => e.content), [company.content]);
    assert.equal("updated_by" in all.entries[0], false);
    assert.deepEqual((await api("/export?scope=global")).entries, all.entries);
    await api("/" + personal.id, "DELETE", undefined, 404);
  }
  await member.api("/sync", "POST", { user_ref: owner.id, entries: [{ ...legacy, content: "Member only", version: 7 }] });
  await viewer.api("/learn", "POST", { category: "goal", content: "Viewer only", user_ref: owner.id });
  assert.deepEqual((await member.api()).entries.map(e => e.content), ["Member only"]);
  assert.deepEqual((await viewer.api()).entries.map(e => e.content), ["Viewer only"]);
  assert.deepEqual((await reloaded()).entries, [personal]);
});

test("members and viewers cannot mutate company data or settings through any action", async () => {
  const { account, owner } = await fixture();
  const incoming = { org_id: "default", global_entries: [company] };
  await owner.api("/sync", "POST", incoming);
  const members = [await account("member"), await account("viewer")];
  const before = await owner.api("?scope=global");
  for (const { api } of members) {
    for (const [path, method, body] of [
      ["/learn", "POST", { scope: "global", entry: company }],
      ["/unscoped?scope=global", "PATCH", { required: true }],
      ["/unscoped?scope=global", "DELETE"],
      ["/unscoped/pin?scope=global", "POST", {}],
      ["/clear", "POST", { scope: "global", confirm: "CLEAR" }],
      ["/global/approve", "POST", { ids: ["unscoped"] }],
      ["/settings", "PUT", { global_auto_learn: true, auto_learn: false }],
      ["/settings", "PUT", { peers: { core_url: "https://other.invalid" } }],
      ["/settings", "PUT", { peer_tokens: { core_token: "forbidden" } }],
      ["/sync", "POST", incoming],
      ["/sync", "POST", { entries: [company] }],
      ["/sync", "POST", { org_id: "default", global_clear_epoch: 2, global_cleared_at: legacy.updated_at }],
    ]) {
      const error = await api(path, method, body, 403);
      assert.equal(error.code, "forbidden", path);
    }
    assert.equal((await api()).auto_learn, true);
  }
  assert.deepEqual(await owner.api("?scope=global"), before);
});

test("suggestions remain owner-only until explicitly approved, including in exports", async () => {
  const { account, owner } = await fixture();
  const { api } = await account("member");
  const automatic = { scope: "global", explicit: false, entry: company };
  await owner.api("/learn", "POST", automatic);
  await owner.api("/learn", "POST", { ...company, explicit: false });
  assert.deepEqual((await owner.api("?scope=global&include_suggested=true")).entries, []);
  await owner.api("/settings", "PUT", { global_auto_learn: true });
  await owner.api("/learn", "POST", automatic);
  assert.deepEqual((await owner.api("?scope=global")).entries, []);
  const [entry] = (await owner.api("?scope=global&include_suggested=true")).entries;
  assert.equal(entry.status, "suggested");
  for (const path of ["?scope=all&include_suggested=true", "/export?scope=global&include_suggested=true"])
    assert.deepEqual((await api(path)).entries, []);
  await owner.api("/global/approve", "POST", { ids: [entry.id] });
  const [approved] = (await api("?scope=global")).entries;
  assert.equal(approved.status, "approved");
  assert.ok(approved.version > entry.version);
});

test("all documented services round trip, bad entries reject the entire batch", async () => {
  const { owner: { api } } = await fixture();
  const services = ["core", "vibe", "bots", "vibe-mobile", "bots-mobile", "vibe-app", "bots-app", "pulse",
    "command-center", "pulse-mobile", "pulse-app", "command-center-mobile", "command-center-app", "core-desktop",
    "vibe-desktop", "bots-desktop", "pulse-desktop", "command-center-desktop"];
  const categories = ["background", "interest", "preference", "convention", "project_learning", "goal"];
  const accepted = id => spec.invariants.find(i => i.id === id).rule.match(/values: (.+)\.$/)[1].split(", ");
  assert.deepEqual(accepted("context-entry-source-service"), services);
  assert.deepEqual(accepted("context-entry-category"), categories);
  const entries = services.map((source_service, i) => ({
    source_service, category: categories[i % categories.length], content: "Service " + source_service,
  }));
  for (const bad of [{ category: "unknown" }, { source_service: "unknown" }, { confidence: 1.5 }])
    await api("/learn", "POST", { entries: [entries[0], { ...entries[1], ...bad }] }, 400);
  for (const bad of [{ scope: "all" }, { status: "other" }, { clear_epoch: -1 }, { clear_epoch: 1.5 },
    { version: 0 }, { required: true }, { required: "false" }, { source_service: "unknown" }])
    await api("/sync", "POST", { entries: [{ ...legacy, ...bad }] }, 400);
  await api("/sync", "POST", { entries: [], source_service: "unknown" }, 400);
  await api("/sync", "POST", { clear_epoch: 1, cleared_at: "invalid" }, 400);
  await api("?source_service=unknown", "GET", undefined, 400);
  await api("/export?format=other", "GET", undefined, 400);
  assert.equal((await api()).revision, 0);
  await api("/learn", "POST", { entries });
  assert.deepEqual((await api()).entries.map(e => e.source_service).sort(), services.sort());
});

test("editing, pinning, combined filters, forgetting and restoring stay in the chosen scope", async () => {
  const { owner: { api } } = await fixture();
  await api("/sync", "POST", { entries: [legacy], global_entries: [{ ...legacy, scope: "global" }], org_id: "default" });
  const path = "/unscoped";
  await api(path + "/pin?scope=global", "POST", {});
  const updated = await api(path + "?scope=global", "PATCH", { content: "Monitor clinics", category: "goal", required: true });
  assert.equal(updated.entry.pinned, true);
  const filters = "?scope=all&q=CLINIC&category=goal&source_service=vibe&pinned=true";
  assert.deepEqual((await api(filters)).entries, [updated.entry]);
  for (const query of ["?category=goal", filters.replace("true", "false"), filters.replace("vibe", "pulse")])
    assert.deepEqual((await api(query)).entries, []);
  await api(path + "/pin?scope=global", "POST", { pinned: false });
  assert.deepEqual((await api(filters)).entries, []);
  await api(path + "?scope=global", "DELETE");
  assert.equal((await api("?scope=all")).entries[0].content, legacy.content);
  const restored = await api(path + "?scope=global", "PATCH", { active: true, required: false });
  assert.equal(restored.entry.active, true);
  assert.equal(restored.entry.required, false);
  assert.ok(restored.entry.version > updated.entry.version);
});

test("company screening covers edits, batches and sync, with redaction on both personal exports", async () => {
  const { owner: { api }, db } = await fixture();
  const secret = "postgres://user:private-value@db.invalid/records";
  const rejected = { ...company, content: "Keep records in " + secret };
  for (const [path, method, body] of [
    ["/learn", "POST", { scope: "global", entries: [company, { ...rejected, id: "second" }] }],
    ["/learn", "POST", { scope: "global", entry: { ...company, source_ref: "person@example.org" } }],
    ["/sync", "POST", { entries: [legacy], global_entries: [rejected], org_id: "default" }],
  ]) {
    const failure = await api(path, method, body, 400);
    assert.equal(failure.code, "secret_detected");
    assert.ok(!JSON.stringify(failure).includes(secret));
  }
  assert.deepEqual((await api("?scope=all")).entries, []);
  await api("/sync", "POST", { org_id: "default", global_entries: [company] });
  const edit = await api("/unscoped?scope=global", "PATCH", { content: secret }, 400);
  assert.equal(edit.code, "secret_detected");
  assert.ok(!JSON.stringify([...db]).includes(secret));
  await api("/learn", "POST", { category: "goal", content: rejected.content });
  for (const format of ["json", "markdown"]) {
    const exported = JSON.stringify(await api("/export?scope=all&format=" + format));
    assert.match(exported, /Keep records/);
    assert.match(exported, /\[REDACTED\]/);
    assert.doesNotMatch(exported, /private-value/);
  }
});

test("both scopes resolve tombstones by version, then break live ties by time and pin", async () => {
  const { owner: { api } } = await fixture();
  for (const scope of ["user", "global"]) {
    const field = scope === "global" ? "global_entries" : "entries";
    const sync = (entry) => api("/sync", "POST", { org_id: "default", [field]: [{ ...legacy, scope, ...entry }] });
    const read = async () => (await api("?scope=" + scope + "&include_inactive=true")).entries[0];
    const later = { version: 2, updated_at: "2026-01-02T00:00:00Z", pinned: true };
    const forgotten = { version: 2, active: false, pinned: true };
    await sync(later);
    await sync(forgotten);
    await sync(later);
    const tombstone = await read();
    assert.equal(tombstone.active, false);
    assert.equal(tombstone.pinned, false);
    await sync({ version: 3 });
    await sync(forgotten);
    assert.equal((await read()).active, true);
    await sync({ version: 3, pinned: true });
    await sync({ version: 3 });
    assert.equal((await read()).pinned, true);
    await sync({ ...later, version: 3, pinned: false });
    assert.equal((await read()).pinned, false);
  }
});

test("automatic saves never revive forgotten text by changing its ID or case", async () => {
  const { owner: { api } } = await fixture();
  const { entry } = await api("/learn", "POST", { content: "Short reports", category: "preference" });
  const { entry: tombstone } = await api("/" + entry.id, "DELETE");
  const replacement = { content: "  SHORT    reports  ", id: "different" };
  await api("/learn", "POST", { entry: replacement, explicit: false });
  assert.deepEqual((await api()).entries, []);
  const { entry: restored } = await api("/learn", "POST", { entry: replacement, explicit: true });
  assert.equal(restored.id, entry.id);
  assert.equal(restored.version, tombstone.version + 1);
});

test("scoped clear increments the clock and each changed revision, preventing stale revival", async () => {
  const { account, owner } = await fixture();
  const { api } = await account("member", { workspace_id: owner.workspace_id });
  await owner.api("/settings", "PUT", { global_auto_learn: true });
  await owner.api("/sync", "POST", { entries: [legacy], global_entries: [company], org_id: "default" });
  await api("/sync", "POST", { entries: [
    { ...legacy, pinned: true }, { ...legacy, id: "two", content: "Intake" },
    { ...legacy, id: "old", content: "Already forgotten", active: false },
  ] });
  const english = await api("/clear", "POST", {}, 400);
  const spanish = await api("/clear", "POST", { confirm: "clear" }, 400, { "Accept-Language": "es" });
  assert.equal(english.code, "confirmation_required");
  assert.equal(spanish.code, english.code);
  assert.notEqual(spanish.error, english.error);
  const before = await api();
  const clear = await api("/clear", "POST", { confirm: "CLEAR", disable_auto_learn: true });
  assert.equal(clear.revision, before.revision + 2);
  assert.equal(clear.clear_epoch, 1);
  assert.equal(clear.global_clear_epoch, 0);
  assert.equal(clear.auto_learn, false);
  assert.equal(clear.global_auto_learn, true);
  assert.ok(Date.parse(clear.cleared_at));
  const inactive = (await api("?include_inactive=true")).entries;
  assert.equal(inactive.length, 3);
  for (const entry of inactive) {
    assert.equal(entry.active, false);
    assert.equal(entry.pinned, false);
    assert.equal(entry.version, entry.id === "old" ? 1 : 2);
    if (entry.id !== "old") {
      assert.equal(entry.clear_epoch, 1);
      assert.equal(entry.updated_at, clear.cleared_at);
    }
  }
  const stale = { ...legacy, id: "unseen", content: "Missed by this peer", updated_at: clear.cleared_at };
  await api("/sync", "POST", { entries: [stale, { ...legacy, version: 99 }] });
  assert.deepEqual((await api()).entries, []);
  await api("/learn", "POST", { explicit: true, entry: legacy });
  const [restored] = (await api()).entries;
  assert.equal(restored.version, 100);
  assert.equal(restored.clear_epoch, 1);
  assert.equal((await owner.api("?scope=all")).entries.length, 2);
  const global = await owner.api("/clear", "POST", { scope: "global", confirm: "CLEAR", disable_auto_learn: true });
  assert.equal(global.global_clear_epoch, 1);
  assert.equal(global.clear_epoch, 0);
  assert.equal(global.global_auto_learn, false);
  assert.equal(global.auto_learn, true);
  assert.ok(Date.parse(global.global_cleared_at));
  assert.deepEqual((await api("?scope=all")).entries, [restored]);
  assert.deepEqual((await owner.api("?scope=all")).entries.map(e => e.content), [legacy.content]);
});

test("incoming clear metadata sweeps stale entries even without a tombstone list", async () => {
  const { owner: { api } } = await fixture();
  await api("/sync", "POST", { entries: [legacy], global_entries: [company], org_id: "default" });
  await api("/sync", "POST", { global_clear_epoch: 3, global_cleared_at: legacy.updated_at, org_id: "default" });
  assert.equal((await api("?scope=all")).entries[0].scope, "user");
  assert.deepEqual((await api("?scope=global")).entries, []);
  await api("/sync", "POST", { clear_epoch: 2, cleared_at: legacy.updated_at });
  await api("/sync", "POST", { clear_epoch: 1, cleared_at: legacy.updated_at, entries: [legacy] });
  const state = await api("?scope=all");
  assert.equal(state.clear_epoch, 2);
  assert.equal(state.global_clear_epoch, 3);
  assert.deepEqual(state.entries, []);
  const fresh = { ...legacy, id: "new", content: "Fresh", updated_at: "2026-01-02T00:00:00Z" };
  await api("/sync", "POST", { entries: [fresh] });
  assert.deepEqual((await api()).entries.map(e => e.id), ["new"]);
});

test("peer credentials are write-only, scoped to sync, and route by Core subject and organization", async () => {
  const { app, owner, account } = await fixture();
  const member = await account("member", { core_sub: "core-person" });
  const token = crypto.randomUUID(), peer = client(app, token);
  const settings = await owner.api("/settings", "PUT", { peer_tokens: { core_token: token } });
  assert.equal(settings.peer_auth.core, true);
  const changed = await owner.api("/settings", "PUT", { auto_learn: false });
  assert.equal(changed.peer_auth.core, true);
  assert.equal((await member.api()).auto_learn, true);
  for (const response of [settings, changed, await owner.api(), await owner.api("/export?scope=all")]) {
    const serialized = JSON.stringify(response);
    assert.ok(!serialized.includes(token) && !serialized.includes("peer_tokens"));
  }
  await peer("", "GET", undefined, 401);
  const payload = { source_service: "core", entries: [legacy] };
  assert.equal((await peer("/sync", "POST", payload, 400)).code, "user_required");
  const both = { ...payload, user_ref: "core-person", global_entries: [company] };
  await peer("/sync", "POST", { ...both, org_id: "default", source_service: "bots" }, 403);
  await peer("/sync", "POST", { ...payload, user_ref: "unlinked" }, 400);
  await peer("/sync", "POST", { ...both, org_id: "other" }, 403);
  assert.deepEqual((await member.api("?scope=all")).entries, []);
  await peer("/sync", "POST", { ...both, org_id: "default" });
  assert.deepEqual((await member.api()).entries.map(e => e.content), [legacy.content]);
  assert.deepEqual((await owner.api()).entries, []);
  assert.deepEqual((await owner.api("?scope=global")).entries.map(e => e.content), [company.content]);
  await peer("/sync", "POST", { ...payload, user_ref: owner.id });
  assert.equal((await owner.api()).entries.length, 1);
  const removed = await owner.api("/settings", "PUT", { peer_tokens: { core_token: "" } });
  assert.equal(removed.peer_auth.core, false);
  await peer("/sync", "POST", { ...payload, user_ref: owner.id }, 401);
});

test("Core receives an authenticated snapshot, returns both scopes and sees subsequent clears", async t => {
  const { account, owner } = await fixture();
  const { api } = await account("member", { core_sub: "core-person" });
  const token = crypto.randomUUID();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const request = new Request(url, init), data = await request.json();
    calls.push({ request, data });
    return Response.json({
      ok: true, api_version: version, user_ref: data.user_ref, org_id: "default",
      entries: [legacy], global_entries: [company], global_clear_epoch: 0,
    });
  });
  await api("/learn", "POST", { category: "goal", content: "Research scheduling" });
  await owner.api("/learn", "POST", { scope: "global", category: "goal", content: "Reach clinics" });
  await owner.api("/settings", "PUT", { peers: { core_url: "https://core.test" }, peer_tokens: { core_token: token } });
  const sync = await api("/sync", "POST", {});
  const { request, data } = calls.at(-1);
  assert.equal(request.url, "https://core.test/api/context/system/sync");
  assert.equal(request.method, "POST");
  assert.equal(request.redirect, "manual");
  assert.ok(request.headers.get("Authorization") === "Bearer " + token);
  assert.ok(!request.headers.has("cookie"));
  assert.ok(!JSON.stringify([data, sync]).includes(token));
  assert.equal(data.user_ref, "core-person");
  assert.equal(data.org_id, "default");
  assert.equal(data.source_service, "pulse");
  assert.deepEqual(data.entries.map(e => e.scope), ["user"]);
  assert.deepEqual(data.global_entries.map(e => e.scope), ["global"]);
  assert.equal((await api("?scope=all")).entries.length, 4);
  assert.equal((await owner.api()).entries.length, 0);
  const clear = await api("/clear", "POST", { confirm: "CLEAR" });
  assert.equal(clear.peer_status.core.ok, true);
  const snapshot = calls.at(-1).data;
  assert.equal(snapshot.clear_epoch, 1);
  assert.equal(snapshot.cleared_at, clear.cleared_at);
  assert.equal(snapshot.entries.length, 2);
  assert.ok(snapshot.entries.every(e => !e.active && !e.pinned));
  assert.deepEqual((await api()).entries, []);
});

test("legacy and unavailable peers report partial sync without losing local changes", async t => {
  const { owner: { api } } = await fixture();
  const token = crypto.randomUUID();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const req = new Request(url, init);
    if (new URL(req.url).hostname === "legacy.test") return Response.json({ ok: true, entries: [legacy] });
    if (new URL(req.url).hostname === "core.test") return Response.json({
      ok: true, entries: [{ ...legacy, version: 10, content: "Wrong user's entry" }], user_ref: "other-account",
    });
    return Response.redirect("https://other.invalid", 307);
  });
  await api("/settings", "PUT", { peers: { core_url: "file:///tmp" } }, 400);
  await api("/settings", "PUT", { auto_learn: false, peer_tokens: { core_token: true } }, 400);
  assert.equal((await api()).auto_learn, true);
  await api("/learn", "POST", { category: "goal", content: "Local interest" });
  await api("/settings", "PUT", {
    peers: { core_url: "https://core.test", vibe_url: "https://legacy.test", bots_url: "https://redirect.test" },
    peer_tokens: { core_token: crypto.randomUUID(), vibe_token: token, bots_token: crypto.randomUUID() },
  });
  const result = await api("/sync", "POST", {});
  assert.deepEqual(result.unsupported_scopes, ["global"]);
  assert.equal(result.peer_status.core.ok, false);
  assert.equal(result.peer_status.bots.ok, false);
  assert.equal(result.peer_status.vibe.ok, true);
  assert.deepEqual((await api()).entries.map(e => e.content).sort(), ["Local interest", legacy.content]);
  const settings = await api("/settings", "PUT", { peers: { vibe_url: "https://replacement.test" } });
  assert.equal(settings.peer_auth.vibe, false);
  assert.equal(settings.peer_auth.core, true);
  assert.equal(settings.peers.bots_url, "https://redirect.test");
});

test("legacy personal rows stay private and mixed learning never promotes an unscoped entry", async () => {
  const { db, owner } = await fixture();
  db.put("system_context:" + owner.id, { revision: 1, entries: [legacy] });
  const before = await owner.api();
  assert.deepEqual(before.entries, [{ ...legacy, scope: "user", status: "approved", clear_epoch: 0 }]);
  await owner.api("/learn", "POST", { entries: [legacy, company] }, 400);
  assert.deepEqual((await owner.api("?scope=global")).entries, []);
  assert.deepEqual(await owner.api(), before);
});

test("a scoped clear interleaved with a pending Core exchange survives its stale reply", async t => {
  const { owner: { api } } = await fixture();
  const { promise: started, resolve: notify } = Promise.withResolvers();
  const { promise: reply, resolve: complete } = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const snapshot = JSON.parse(init.body);
    if (snapshot.clear_epoch) return Response.json({ ok: true });
    notify();
    await reply;
    return Response.json({ ...snapshot, ok: true, source_service: "core" });
  });
  await api("/learn", "POST", { content: "Before the clear", pinned: true });
  await api("/settings", "PUT", { peers: { core_url: "https://core.test" }, peer_tokens: { core_token: crypto.randomUUID() } });
  const pending = api("/sync", "POST", {});
  await started;
  await api("/clear", "POST", { confirm: "CLEAR" });
  complete();
  const synced = await pending;
  assert.equal(synced.clear_epoch, 1);
  assert.equal(synced.entries[0].active, false);
  assert.deepEqual((await api()).entries, []);
});

const numbered = (count, name, fields) => Array.from({ length: count }, (_, i) => ({
  ...legacy, id: name + i, content: name + " " + i, scope: "user", status: "approved", clear_epoch: 0, ...fields,
}));
const sizes = data => [data.entries.length, data.global_entries.length];
const stored = (db, key) => db.get(key).entries.map(e => e.id).sort();

test("two peers with pages exchange stores of any size in both directions, one bounded request at a time", async t => {
  const local = await fixture(), remote = await fixture(), token = crypto.randomUUID();
  const mine = "system_context:" + local.owner.id, theirs = "system_context:" + remote.owner.id;
  const shared = "system_context_global:default";
  const user = remote.db.get("user:owner@example.org");
  remote.db.put("user:owner@example.org", { ...user, core_sub: local.owner.id });
  await remote.owner.api("/settings", "PUT", { peer_tokens: { pulse_token: token } });
  await local.owner.api("/settings", "PUT", { peers: { core_url: "https://core.test" }, peer_tokens: { core_token: token } });
  // Tombstones count toward the size of a store, too.
  local.db.put(mine, { revision: 1, entries: [...numbered(900, "mine"), ...numbered(300, "gone", { active: false })] });
  remote.db.put(theirs, { revision: 1, entries: numbered(1700, "theirs") });
  remote.db.put(shared, { ...remote.db.get(shared), entries: numbered(400, "rule", { scope: "global", org_id: "default", required: false }) });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const response = await remote.app.fetch(new Request(url, init));
    calls.push({ sent: JSON.parse(init.body), reply: await response.clone().json() });
    return response;
  });
  const { peer_status } = await local.owner.api("/sync", "POST", {});
  assert.deepEqual(peer_status.core, { peer: "core", ok: true, unsupported: false });
  assert.equal(calls.length, 4);
  for (const { sent, reply } of calls)
    for (const data of [sent, reply]) assert.ok(sizes(data)[0] + sizes(data)[1] <= 1000, String(sizes(data)));
  assert.deepEqual(calls.map(({ sent }) => [...sizes(sent), sent.cursor]),
    [[1000, 0, undefined], [200, 0, "1000"], [0, 0, "2000"], [0, 0, "3000"]]);
  assert.deepEqual(calls.map(({ reply }) => reply.next_cursor), ["1000", "2000", "3000", null]);
  assert.equal(stored(local.db, mine).length, 2900);
  assert.deepEqual(stored(local.db, mine), stored(remote.db, theirs));
  assert.deepEqual(stored(local.db, shared), stored(remote.db, shared));
  assert.equal(local.db.get(mine).entries.filter(e => !e.active).length, 300);
  // Nothing is left to merge the next time.
  const { revision } = local.db.get(mine);
  await local.owner.api("/sync", "POST", {});
  assert.equal(local.db.get(mine).revision, revision);
});

test("a peer without pages still merges large stores in both directions", async t => {
  const { app, db, owner } = await fixture(), token = crypto.randomUUID(), key = "system_context:" + owner.id;
  await owner.api("/settings", "PUT", { peers: { core_url: "https://core.test" }, peer_tokens: { core_token: token } });
  db.put(key, { revision: 1, entries: numbered(1001, "mine") });
  // Core keeps every entry it receives and answers with its whole store, and with a second copy of it.
  const known = new Map(numbered(1500, "core").map(e => [e.id, e]));
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const data = JSON.parse(init.body);
    calls++;
    for (const e of data.entries) known.set(e.id, e);
    const entries = [...known.values()];
    return Response.json({ ok: true, service: "core", user_ref: data.user_ref, org_id: "default", entries, delta: entries,
      global_entries: [], capabilities: ["context_global"] });
  });
  const pulled = await owner.api("/sync", "POST", {});
  assert.equal(pulled.peer_status.core.ok, true);
  assert.equal(calls, 2);
  assert.equal(pulled.entries.length, 2501);
  assert.equal(known.size, 2501);
  assert.equal("next_cursor" in pulled, false);
  // The same peer may also send its whole store in one request, and expects all of ours back.
  const peer = client(app, token);
  const pushed = await peer("/sync", "POST", { source_service: "core", scope: "user", user_ref: owner.id,
    entries: [...known.values(), ...numbered(500, "new")] });
  assert.equal(pushed.merged_count, 500);
  assert.equal(pushed.entries.length, 3001);
  assert.equal("next_cursor" in pushed, false);
  await owner.api("/learn", "POST", { entries: numbered(1001, "learned") }, 400);
  for (const page of [{ cursor: "10" }, { page_size: 0 }, { page_size: "10" }, { page_size: 10, cursor: "-1" }, { page_size: 10, cursor: 10 }])
    await owner.api("/sync", "POST", { source_service: "pulse", entries: [], ...page }, 400);
});

test("a page also stays below the size that peers accept, and a repeated cursor ends the exchange", async t => {
  const { db, owner } = await fixture();
  await owner.api("/settings", "PUT", { peers: { core_url: "https://core.test" }, peer_tokens: { core_token: crypto.randomUUID() } });
  db.put("system_context:" + owner.id, { revision: 1, entries: numbered(600, "é", { content: "é".repeat(1500) }) });
  const sent = [];
  let next = () => null;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    sent.push(init.body);
    const { user_ref } = JSON.parse(init.body);
    return Response.json({ ok: true, user_ref, org_id: "default", entries: [], global_entries: [], next_cursor: next() });
  });
  assert.equal((await owner.api("/sync", "POST", {})).peer_status.core.ok, true);
  assert.equal(sent.length, 3);
  for (const body of sent) assert.ok(new TextEncoder().encode(body).length < 1000000);
  assert.equal(sent.flatMap(body => JSON.parse(body).entries).length, 600);
  next = () => "7";
  assert.equal((await owner.api("/sync", "POST", {})).peer_status.core.ok, false);
  assert.equal(sent.length, 5);
});

test("rows of one batch that touch the same entry apply in order", async () => {
  const { owner: { api } } = await fixture();
  const { entry } = await api("/learn", "POST", { content: "Short reports" });
  const { learned } = await api("/learn", "POST", { entries: [
    { id: entry.id, content: "Long reports" }, { content: "short  REPORTS" }, { content: "Short reports", pinned: true },
    { content: "long reports", pinned: true },
  ] });
  assert.deepEqual(learned.map(e => e.version), [2, 1, 2, 3]);
  const { entries } = await api();
  assert.deepEqual(entries.map(e => [e.id === entry.id, e.content, e.pinned]),
    [[true, "long reports", true], [false, "Short reports", true]]);
});

test("an ID may contain a slash and stays reachable as one encoded segment", async () => {
  const { owner: { api } } = await fixture();
  const ids = ["notes/one", "import/preview", "x/pin", "100% ü"];
  await api("/sync", "POST", { entries: ids.map(id => ({ ...legacy, id, content: id })) });
  for (const id of ids) {
    const path = "/" + encodeURIComponent(id);
    assert.equal((await api(path, "PATCH", { content: "Edited " + id })).entry.id, id);
    assert.equal((await api(path + "/pin", "POST", {})).entry.pinned, true);
    assert.equal((await api(path, "DELETE")).entry.active, false);
  }
  await api("/notes/one", "PATCH", { content: "Two segments" }, 404);
  await api("/x/pin", "DELETE", undefined, 404);
});

test("large stores list, export and clear without reaching the size limit of a rule", async () => {
  const { db, owner: { api, id } } = await fixture();
  db.put("system_context:" + id, { revision: 1, entries: numbered(3500, "entry", { content: "Referral notes ".repeat(20) }) });
  assert.equal((await api()).entries.length, 3500);
  assert.equal((await api("/export")).entries.length, 3500);
  assert.equal((await api("/clear", "POST", { confirm: "CLEAR" })).cleared_count, 3500);
  assert.deepEqual((await api()).entries, []);
});

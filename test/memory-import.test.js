import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";
import { KV } from "./adapter.js";
const { PulseApp } = await import("../src/app.ts");

const base = "https://pulse.blasto.dev/api/";
const preview = "/import/preview", commit = "/import/commit";
const vectors = JSON.parse(readFileSync(new URL("./context_redaction.json", import.meta.url), "utf8"));
const MiB = 1024 * 1024;

function client(app, token) {
  return async (path = "", data, status = 200, method = data ? "POST" : "GET") => {
    const headers = token ? { Authorization: "Bearer " + token } : {};
    const file = data instanceof FormData;
    if (!file) headers["Content-Type"] = "application/json";
    const result = await app.fetch(new Request(base + "context/system" + path, {
      method, headers, body: file ? data : JSON.stringify(data),
    }));
    assert.equal(result.status, status, method + " " + path);
    const body = await result.json();
    assert.equal(body.api_version, "2026-12-22");
    assert.equal(body.ok, status === 200);
    return body;
  };
}

async function fixture() {
  const db = new KV(), env = { BLASTO_INVITE_CODES: "TEST" };
  const app = new PulseApp(db, env);
  async function account(role, fields) {
    const email = role + "@example.org";
    const route = role === "owner" ? "setup" : "register";
    const result = await app.fetch(new Request(base + "auth/" + route, {
      method: "POST", body: JSON.stringify({ email, password: "local test password", invite_code: "TEST" }),
    }));
    assert.equal(result.status, 200);
    const { token, user } = await result.json();
    db.put("user:" + email, { ...db.get("user:" + email), role, ...fields });
    return { api: client(app, token), user, token };
  }
  return { db, env, account, visitor: client(app), owner: await account("owner") };
}

function upload(filename, contents, scope = "user", source = "auto") {
  const form = new FormData();
  form.set("file", new Blob([contents]), filename);
  form.set("scope", scope);
  form.set("source", source);
  return form;
}

test("only checked candidates from a signed-in, single-use preview can be saved", async () => {
  const { db, env, visitor, owner: { api, token } } = await fixture();
  await visitor(preview, { text: "Hello world" }, 401);
  await visitor(commit, {}, 401);
  await api(preview, { format: "invalid", text: "Hello world" }, 400);
  await api(preview, upload("invalid.json", "{"), 400);
  const before = await api();
  const { preview_id, items, counts, scope } = await api(preview, {
    text: "1. “I prefer brief answers”\n• Never use jQuery\nShort meetings",
  });
  assert.match(preview_id, /^imp_/);
  assert.equal(scope, "user");
  assert.equal(counts.new, 3);
  assert.deepEqual(items.map(i => [i.index, i.status, i.selected]), [[0, "new", true], [1, "new", true], [2, "new", true]]);
  assert.deepEqual(await api(), before);
  const reloaded = client(new PulseApp(db, env), token);
  await reloaded(commit, { preview_id, items: [{ index: 0 }, { index: 3, content: "Invented" }] }, 400);
  await reloaded(commit, { preview_id, items: [{ candidate_id: "c99" }] }, 400);
  await reloaded(commit, { preview_id, items: [{ candidate_id: items[0].candidate_id, index: 1 }] }, 400);
  assert.deepEqual(await api(), before);
  const body = { preview_id, items: [
    { candidate_id: items[0].candidate_id, content: "Write short replies", category: "convention" },
    { index: 1, selected: false },
  ] };
  const result = await reloaded(commit, body);
  assert.equal(result.imported_count, 1);
  assert.equal(result.revision, 1);
  const saved = (await api()).entries;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].content, "Write short replies");
  assert.equal(saved[0].category, "convention");
  assert.equal(saved[0].source_service, "pulse");
  assert.equal(saved[0].source_ref, "import:generic:" + preview_id);
  assert.equal((await api(commit, body, 404)).code, "not_found");
  assert.ok(!JSON.stringify([...db]).includes("Short meetings"));
});

const chatgpt = JSON.stringify([{ mapping: {
  a: { message: { author: { role: "user" }, content: { parts: ["Tell me more. My name is Anna. I love jazz."] } } },
  b: { message: { author: { role: "assistant" }, content: { parts: ["I prefer spoiling the preview"] } } },
  c: { message: { author: { role: "user" }, content: { parts: ["Please remember that lunch is at noon"] } } },
} }]);
const claude = JSON.stringify([{ project_instructions: "Check formatting", chat_messages: [
  { sender: "human", text: "My goal is to read more" },
  { sender: "assistant", text: "I work as an assistant" },
  { sender: "human", content: [{ type: "text", text: "We use UTC" }, { type: "text", text: "Why?" }] },
] }]);
const mdc = "---\r\ndescription: Format\r\nglobs: **/*.ts\r\nalwaysApply: true\r\n---\r\n# Rules\r\n- Sort imports";
const rows = body => body.items.map(i => [i.category, i.content]);

test("pasted memories, conversation exports, Cursor rules and generic files produce categorized text", async () => {
  const { owner: { api } } = await fixture();
  for (const [input, format, expected] of [
    [upload("conversations.json", chatgpt), "chatgpt_export", [
      ["background", "My name is Anna."], ["interest", "I love jazz."], ["preference", "lunch is at noon"],
    ]],
    [{ source: "chatgpt", text: "* Give examples\n1) My background is in art" }, "chatgpt_memory",
      [["preference", "Give examples"], ["background", "My background is in art"]]],
    [{ format: "chatgpt_memory", text: "Use short sentences" }, "chatgpt_memory", [["preference", "Use short sentences"]]],
    [{ format: "claude", text: "Fast answers\nI aim to write" }, "claude", [["preference", "Fast answers"], ["goal", "I aim to write"]]],
    [{ format: "auto", text: claude }, "claude", [
      ["convention", "Check formatting"], ["goal", "My goal is to read more"], ["convention", "We use UTC"],
    ]],
    [upload(".cursorrules", "# Rules\n* Keep tests"), "cursor", [["convention", "Keep tests"]]],
    [upload("style.mdc", mdc), "cursor", [["convention", "Sort imports"]]],
    [upload("notes.txt", "I work as a designer"), "text", [["background", "I work as a designer"]]],
    [{ format: "markdown", text: "# Goals\n- Our goal is a launch\n- x" }, "markdown", [["goal", "Our goal is a launch"]]],
    [upload("notes.md", "1. 'Keep examples'"), "markdown", [["preference", "Keep examples"]]],
    [{ format: "json", text: '["I am interested in bees",{"category":"project_learning","content":"Test locally"}]' }, "json",
      [["interest", "I am interested in bees"], ["project_learning", "Test locally"]]],
    [{ source: "generic", text: "x".repeat(800) + ". Keep sentences." }, "text", [["preference", "x".repeat(500)], ["preference", "Keep sentences."]]],
  ]) {
    const result = await api(preview, input);
    assert.equal(result.format_detected, format);
    assert.deepEqual(rows(result), expected, format);
  }
  assert.deepEqual((await api()).entries, []);
});

test("large JSON exports retain message authors across parser batches", async () => {
  const { owner: { api } } = await fixture();
  const mapping = Object.fromEntries(Array.from({ length: 640 }, (_, i) => ["node" + i, {
    message: {
      author: { role: i === 0 || i === 639 ? "user" : "assistant" },
      content: { parts: ["I love drawing number " + i] },
    },
  }]));
  const result = await api(preview, upload("conversations.json", JSON.stringify([{ mapping }])));
  assert.deepEqual(rows(result), [["interest", "I love drawing number 0"], ["interest", "I love drawing number 639"]]);
  assert.equal(result.counts.skipped, 638);
});

test("Blasto exports preserve category and pin without silently elevating a member's target", async () => {
  const { account, owner } = await fixture();
  const { api } = await account("member", { workspace_id: owner.user.workspace_id });
  await owner.api("/learn", { scope: "global", content: "Faster releases", category: "goal", pinned: true });
  const exported = await api("/export?scope=global&format=json");
  const result = await api(preview, { text: JSON.stringify(exported) });
  assert.equal(result.format_detected, "blasto");
  assert.equal(result.items[0].note, "personal_only");
  assert.equal(result.items[0].status, "new");
  await api(commit, { preview_id: result.preview_id, items: [{ index: 0 }] });
  const [saved] = (await api()).entries;
  assert.equal(saved.scope, "user");
  assert.equal(saved.category, "goal");
  assert.equal(saved.pinned, true);
  assert.deepEqual(await api("/export?scope=global&format=json"), exported);
});

test("duplicate and forgotten matches are scoped, unchecked and merged or revived only by explicit choice", async () => {
  const { account, owner: { api } } = await fixture();
  const { entry } = await api("/learn", { content: "Keep reports concise" });
  await api("/clear", { confirm: "CLEAR", disable_auto_learn: true });
  const [tombstone] = (await api("?include_inactive=true")).entries;
  const { entry: active } = await api("/learn", { content: "Team lunches" });
  const text = "KEEP   reports CONCISE\nTeam lunches";
  for (const [caller, scope] of [[(await account("member")).api, "user"], [api, "global"]]) {
    const result = await caller(preview, { scope, text });
    assert.equal(result.counts.new, 2);
  }
  const result = await api(preview, { text });
  assert.deepEqual(result.items.map(i => [i.status, i.selected, i.duplicate_of]), [
    ["forgotten_before", false, entry.id], ["duplicate", false, active.id],
  ]);
  assert.equal(result.candidates[0].status, "previously_forgotten");
  assert.equal(result.counts.duplicate, 1);
  assert.equal(result.counts.forgotten_before, 1);
  const saved = await api(commit, { preview_id: result.preview_id, items: [{ index: 0 }, { index: 1 }] });
  assert.equal(saved.imported_count, 1);
  assert.equal(saved.merged_count, 1);
  const current = await api();
  assert.equal(current.entries.length, 2);
  const restored = current.entries.find(e => e.id === entry.id);
  assert.ok(restored.active && restored.version > tombstone.version);
  assert.equal(restored.clear_epoch, current.clear_epoch);
  assert.equal(current.auto_learn, false);
});

test("preview and edited commit both scrub shared redaction vectors, including multiline private keys", async () => {
  const { db, owner: { api } } = await fixture();
  const text = [...vectors.secret, ...vectors.safe, "Keep this " + vectors.secret[0], "Edit me"].join("\n");
  const result = await api(preview, { text });
  const count = vectors.secret.length;
  assert.equal(result.counts.dropped_secret, count);
  assert.equal(result.counts.secret_removed, 1);
  for (const item of result.items.slice(0, count)) {
    assert.equal(item.status, "dropped_secret");
    assert.equal(item.selected, false);
    assert.equal(item.content, "[REDACTED]");
  }
  assert.deepEqual(result.items.slice(count, -2).map(i => i.content), vectors.safe);
  assert.equal(result.items.at(-2).content, "Keep this [REDACTED]");
  const duringReview = JSON.stringify([...db]);
  const saved = await api(commit, { preview_id: result.preview_id, items: [
    { index: 0, content: "Force a previously dropped item" },
    { index: count, content: vectors.secret[1] },
    { index: result.items.at(-1).index, content: "Review " + vectors.secret.join(", ") },
  ] });
  assert.equal(saved.skipped_count, 2);
  assert.equal(saved.imported_count, 1);
  const current = await api();
  assert.equal(current.entries[0].content, "Review " + vectors.secret.map(() => "[REDACTED]").join(", "));
  const serialized = duringReview + JSON.stringify([result, saved, current, ...db]);
  for (const [i, secret] of vectors.secret.entries()) assert.ok(!serialized.includes(secret), "secret vector " + i);
  assert.ok(!serialized.includes("EXAMPLE"));
});

test("only owners can preview and commit Company memory, with contacts flagged and unchecked", async () => {
  const { owner, account, db } = await fixture();
  const scope = "global", text = [...vectors.personal, "Our goal is reliability"].join("\n");
  const result = await owner.api(preview, { text, scope });
  assert.equal(result.counts.secret_removed, vectors.personal.length);
  assert.ok(result.items.slice(0, -1).every(i => i.status === "secret_removed" && !i.selected && i.content === "[REDACTED]"));
  const body = { scope, preview_id: result.preview_id, items: [{ index: result.items.at(-1).index, org_id: "spoof", updated_by: "spoof" }] };
  const { api } = await account("member", { workspace_id: owner.user.workspace_id });
  for (const caller of [api, (await account("viewer")).api]) {
    assert.equal((await caller(preview, { scope, text }, 403)).code, "forbidden");
    await caller(preview, upload("team.txt", text, scope), 403);
    assert.equal((await caller(commit, body, 403)).code, "forbidden");
  }
  const key = "user:" + owner.user.email, original = db.get(key);
  db.put(key, { ...original, role: "member" });
  await owner.api(commit, body, 403);
  db.put(key, original);
  await owner.api(commit, body);
  const [entry] = (await owner.api("?scope=global")).entries;
  assert.equal(entry.updated_by, owner.user.id);
  assert.equal(entry.org_id, "default");
  assert.equal(entry.status, "approved");
  assert.equal((await api("?scope=global")).entries[0].content, "Our goal is reliability");
  assert.deepEqual((await api()).entries, []);
  for (const value of vectors.personal) assert.ok(!JSON.stringify([result, ...db]).includes(value));
});

test("caller and scope must match, and previews expire after exactly thirty minutes", async t => {
  const { db, owner, account } = await fixture();
  const member = await account("member", { workspace_id: owner.user.workspace_id });
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const result = await owner.api(preview, { text: "Only for this account" });
  const expiring = await owner.api(preview, { text: "Expired candidate" });
  const body = { preview_id: result.preview_id, items: [{ index: 0 }] };
  assert.equal(Date.parse(result.expires_at), now + 30 * 60_000);
  assert.equal((await member.api(commit, { ...body, user_ref: owner.user.id }, 404)).code, "not_found");
  await owner.api(commit, { ...body, scope: "global" }, 404);
  now += 30 * 60_000 - 1;
  assert.equal((await owner.api(commit, body)).imported_count, 1);
  now++;
  assert.equal((await owner.api(commit, { ...body, preview_id: expiring.preview_id }, 404)).code, "not_found");
  assert.ok(!JSON.stringify([...db]).includes("Expired candidate"));
  assert.deepEqual((await owner.api()).entries.map(e => e.content), ["Only for this account"]);
  assert.deepEqual((await member.api()).entries, []);
});

test("commits use the correct Core account or organization, never importing settings or credentials", async t => {
  const { owner, account, db } = await fixture();
  const { api } = await account("member", { core_sub: "linked-member" });
  const token = crypto.randomUUID(), calls = [];
  await owner.api("/settings", { peers: { core_url: "https://core.test" }, peer_tokens: { core_token: token } }, 200, "PUT");
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const request = new Request(url, init);
    calls.push({ request, data: await request.json() });
    return Response.json({ ok: true, capabilities: ["context_global"] });
  });
  const first = await api(preview, { text: "Individual interest" });
  assert.equal(calls.length, 0);
  const personal = await api(commit, { preview_id: first.preview_id, items: [{ index: 0 }], user_ref: owner.user.id });
  const other = { peers: { core_url: "https://replacement.test" }, peer_tokens: { core_token: "ignored" }, auto_learn: false };
  const team = await owner.api(preview, { scope: "global", text: JSON.stringify({ ...other, entries: [{ content: "Team standard" }] }) });
  const company = await owner.api(commit, { ...other, scope: "global", preview_id: team.preview_id, items: [{ index: 0 }] });
  const local = await api(preview, { text: "Local only" });
  await api(commit, { preview_id: local.preview_id, items: [{ index: 0 }], sync: false });
  assert.equal(calls.length, 2);
  for (const { request } of calls) {
    assert.equal(request.url, "https://core.test/api/context/system/sync");
    assert.equal(request.redirect, "manual");
    assert.equal(request.headers.get("authorization"), "Bearer " + token);
  }
  assert.equal(calls[0].data.user_ref, "linked-member");
  assert.deepEqual(calls[0].data.entries.map(e => [e.scope, e.content]), [["user", "Individual interest"]]);
  assert.ok(!("global_entries" in calls[0].data));
  assert.equal(calls[1].data.org_id, "default");
  assert.deepEqual(calls[1].data.global_entries.map(e => [e.scope, e.content]), [["global", "Team standard"]]);
  assert.ok(!("entries" in calls[1].data) && !("user_ref" in calls[1].data));
  assert.equal(personal.peer_status.core.ok, true);
  assert.deepEqual(company.results, [{ peer: "core", ok: true, unsupported: false }]);
  assert.ok(!JSON.stringify([personal, company, team, calls]).includes(token));
  assert.equal((await owner.api()).auto_learn, true);
  assert.ok(!JSON.stringify([...db]).includes("replacement.test"));
});

// Small ZIP32 fixture with matching local and central headers. Some tests
// deliberately lie about uncompressed lengths to exercise the stream limit.
function zip(files) {
  const entries = [], directory = [];
  let offset = 0;
  for (const [path, value, deflate = false, declared] of files) {
    const name = Buffer.from(path), data = Buffer.from(value);
    const compressed = deflate ? deflateRawSync(data) : data;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(deflate ? 8 : 0, 8);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(declared ?? data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4);
    record.writeUInt32LE(offset, 42);
    entries.push(header, name, compressed);
    directory.push(record, name);
    offset += header.length + name.length + compressed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...entries, central, end]);
}

test("ZIP uploads read only supported safe paths, for both compressed and stored files", async () => {
  const { owner: { api } } = await fixture();
  for (const [source, exportData] of [["chatgpt_export", chatgpt], ["claude", claude]]) {
    const file = zip([["conversations.json", exportData, true]]);
    const response = await api(preview, upload("export.zip", file));
    assert.equal(response.format_detected, source);
    assert.deepEqual(rows(response), rows(await api(preview, { format: source, text: exportData })));
  }
  const archive = zip([
    ["dir/../.cursorrules", "Traversal"], ["/.cursorrules", "Absolute"], ["C:\\.cursorrules", "Drive"],
    ["..\\.cursor\\rules\\evil.mdc", "Backslash"], ["misc.mdc", "Unsupported"], ["notes.txt", "Ignored"],
    [".cursorrules", "Check changes"], [".cursor/rules/style.mdc", mdc, true],
  ]);
  const response = await api(preview, upload("rules.zip", archive));
  assert.deepEqual(rows(response), [["convention", "Check changes"], ["convention", "Sort imports"]]);
});

test("archives reject nested, malformed, oversized and overpopulated inputs before saving", async () => {
  const { owner: { api } } = await fixture();
  const review = (contents, status) => api(preview, upload("export.zip", contents), status);
  await review("broken archive", 400);
  await review(zip([["nested.zip", zip([[".cursorrules", "Nested"]])]]), 400);
  await review(zip([[".cursorrules", zip([[".cursorrules", "Disguised archive"]])]]), 400);
  const corrupt = zip([[".cursorrules", "Altered data"]]);
  corrupt[30 + ".cursorrules".length] ^= 1;
  await review(corrupt, 400);
  await review(zip([[".cursorrules", "A".repeat(5000), true, 2]]), 413);
  await review(zip([[".cursorrules", "A", true, 25 * MiB], ["notes.txt", "B", true, 25 * MiB + 1]]), 413);
  await review(zip(Array.from({ length: 2001 }, (_, i) => ["note" + i, ""])), 413);
  await review(Buffer.alloc(20 * MiB + 1), 413);
  await api(preview, { text: "á".repeat(MiB / 2 + 1) }, 413);
  assert.deepEqual((await api()).entries, []);
});

test("large pastes keep global indexes and counts, including keys spanning input batches", async () => {
  const { owner: { api }, db } = await fixture();
  const lines = Array.from({ length: 1030 }, (_, index) => "Saved preference " + index);
  lines.splice(199, 0, "-----BEGIN PRIVATE KEY-----", "NEVER_STORE_THIS", "-----END PRIVATE KEY-----");
  const result = await api(preview, { text: lines.join("\n") });
  assert.equal(result.counts.new, 1030);
  assert.equal(result.counts.dropped_secret, 1);
  assert.equal(result.items.length, 1031);
  assert.ok(!JSON.stringify([result, ...db]).includes("NEVER_STORE_THIS"));
  const selected = result.items.filter(item => item.selected).slice(-51);
  const repeat = [...selected, selected[0]];
  await api(commit, { preview_id: result.preview_id, items: repeat }, 400);
  assert.equal((await api()).entries.length, 0);
  const saved = await api(commit, { preview_id: result.preview_id, items: selected });
  assert.equal(saved.imported_count, 51);
  assert.deepEqual((await api()).entries.map(entry => entry.content), lines.slice(-51));
  const sentences = await api(preview, { text: "a".repeat(50000) + ". I love science." });
  assert.deepEqual(rows(sentences), [["preference", "a".repeat(500)], ["interest", "I love science."]]);
  const exactLimit = await api(preview, { text: "a".repeat(MiB) });
  assert.equal(exactLimit.items[0].content, "a".repeat(500));
});

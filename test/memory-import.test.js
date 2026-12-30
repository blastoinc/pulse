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
  const db = new KV(), env = { BLASTO_SETUP_CODE: "TEST", BLASTO_INVITE_CODES: "TEST" };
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

const message = (role, text, extra) => ({ message: { author: { role }, content: { content_type: "text", parts: [text] }, ...extra } });

test("a long message beside others is split within the limit, and nothing is read twice", async () => {
  const { owner: { api } } = await fixture();
  const chat = mapping => JSON.stringify([{ title: "Chat", mapping }]);
  const reported = await api(preview, upload("conversations.json", chat({
    a: message("user", "I love jazz."), b: message("assistant", "a".repeat(35000)), c: message("assistant", "b".repeat(10000)),
  })));
  assert.deepEqual(rows(reported), [["interest", "I love jazz."]]);
  assert.equal(reported.counts.skipped, 2);

  // Long text of the user, other alphabets, escapes and large metadata, in the order of the conversation.
  const long = (start, text) => start + ". " + (text + ". ").repeat(Math.ceil(60000 / text.length));
  const mixed = await api(preview, upload("conversations.json", chat({
    a: message("user", "I love tea."),
    b: message("user", long("My name is Anna", "今日は会議の準備をしています")),
    c: message("user", long("I love \"quotes\"", "\"\\\"\\")),
    d: message("user", "My goal is to rest.", { metadata: { trace: "x".repeat(50000) } }),
    e: message("assistant", long("I love repeating you", "Sure")),
    f: message("user", "We use UTC."),
  })));
  assert.deepEqual(rows(mixed), [["interest", "I love tea."], ["background", "My name is Anna."], ["interest", "I love \"quotes\"."],
    ["goal", "My goal is to rest."], ["convention", "We use UTC."]]);

  // Instructions beside a long list of messages are one memory, not one for each piece.
  const project = { project_instructions: "Check formatting", chat_messages: [
    ...Array.from({ length: 40 }, (_, i) => ({ sender: "assistant", text: i + "x".repeat(3000) })),
    { sender: "human", text: "My goal is to read more" },
  ] };
  for (const data of [[project], project])
    assert.deepEqual(rows(await api(preview, upload("conversations.json", JSON.stringify(data)))),
      [["convention", "Check formatting"], ["goal", "My goal is to read more"]]);

  const entries = Array.from({ length: 300 }, (_, i) => ({ content: "Rule " + i + " " + "x".repeat(200), category: "goal", pinned: i === 299 }));
  const blasto = await api(preview, { text: JSON.stringify({ source_service: "pulse", scope: "user", entries, notes: ["y".repeat(30000), "z".repeat(30000)] }) });
  assert.equal(blasto.format_detected, "blasto");
  assert.deepEqual(blasto.items.map(i => i.content), entries.map(e => e.content));
  assert.ok(blasto.items.every(i => i.category === "goal" && i.pinned === (i.index === 299)));
});

test("many short entries inside a small export are split like a bare list", async () => {
  const { owner: { api } } = await fixture();
  const entries = Array.from({ length: 1100 }, (_, i) => ({ content: "Rule " + i }));
  const contents = result => result.items.map(item => item.content);
  const bare = await api(preview, { text: JSON.stringify(entries) });
  assert.deepEqual(contents(bare), entries.map(entry => entry.content));
  for (const key of ["entries", "global_entries"])
    assert.deepEqual(contents(await api(preview, { text: JSON.stringify({ [key]: entries }) })), contents(bare));

  // No single list is long here, but together they hold more than one call may.
  const chats = Array.from({ length: 3 }, (_, chat) => ({ chat_messages: Array.from({ length: 450 }, (_, i) =>
    i ? { sender: "human", text: "" } : { sender: "human", text: "My goal is to read book " + chat }) }));
  const goals = chats.map((_, chat) => ["goal", "My goal is to read book " + chat]);
  for (const data of [chats, { conversations: chats }]) {
    const result = await api(preview, upload("conversations.json", JSON.stringify(data)));
    assert.deepEqual(rows(result), goals);
    assert.equal(result.counts.skipped, 3 * 449);
  }
  const projects = Array.from({ length: 1100 }, (_, i) => ({ instructions: "Rule " + i }));
  assert.equal((await api(preview, upload("projects.json", JSON.stringify({ projects })))).items.length, 1100);
});

test("one long text in an export is divided, and a message with two copies is read once", async () => {
  const { owner: { api } } = await fixture();
  const statements = Array.from({ length: 1100 }, (_, i) => "Rule " + i);
  const content = statements.join("\n");
  const pasted = (await api(preview, { text: content })).items;
  assert.equal(pasted.length, 1100);
  const contents = result => result.items.map(item => item.content);
  assert.deepEqual(contents(await api(preview, { text: JSON.stringify({ content }) })), contents({ items: pasted }));
  assert.deepEqual(contents(await api(preview, { text: JSON.stringify([{ content: content.replaceAll("\n", "\r\n") }]) })), contents({ items: pasted }));

  const liked = statements.map((_, i) => "I love tea " + i + ".");
  for (const separator of ["\n", " "]) {
    const chat = await api(preview, upload("conversations.json",
      JSON.stringify([{ mapping: { a: message("user", liked.join(separator)) } }])));
    assert.deepEqual(rows(chat), liked.map(text => ["interest", text]));
  }

  // The end of a divided line is still read as sentences, and the lines after it stay whole.
  const rules = Array.from({ length: 930 }, (_, i) => "Rule " + i + ".");
  const divided = await api(preview, { text: JSON.stringify({ content: rules.join(" ") + "\nUse tabs. Never spaces." }) });
  assert.deepEqual(contents(divided), [...rules, "Use tabs. Never spaces."]);

  // A private key stays hidden where the text is divided inside it.
  const key = "-----BEGIN PRIVATE KEY-----\n" + "c2VjcmV0\n".repeat(50) + "-----END PRIVATE KEY-----";
  const lines = [...statements.slice(0, 880), key, ...statements.slice(880)].join("\n");
  const hidden = await api(preview, { text: JSON.stringify({ content: lines }) });
  assert.ok(!JSON.stringify(hidden).includes("c2VjcmV0"));
  assert.ok(contents(hidden).includes("Rule 1099"));

  // A credential on the line after its label stays hidden, wherever a batch or a call ends.
  const secret = "correct-horse-battery-staple";
  for (const at of [195, 199, 200, 201, 399, 898, 900, 999, 1000]) {
    for (const label of ["password:", "password:\n", "bearer"]) {
      const lines = [...statements.slice(0, at), label, secret, ...statements.slice(at)].join("\n");
      for (const body of [{ text: lines }, { text: JSON.stringify({ content: lines }) }]) {
        const result = await api(preview, body);
        assert.ok(!JSON.stringify(result).includes(secret), at + " " + label);
        const found = new Set(contents(result));
        assert.ok(statements.every(value => found.has(value)), "missing at " + at);
      }
    }
  }

  // A heading is skipped to its end, however long it is.
  const heading = "# " + statements.slice(0, 930).map((_, i) => "Heading " + i + ".").join(" ") + "\nKeep this rule";
  for (const body of [{ text: JSON.stringify({ content: heading }) }])
    assert.deepEqual(contents(await api(preview, body)), ["Keep this rule"]);

  const text = "I prefer tea. " + "x".repeat(22000);
  for (const extra of [{}, { note: "y".repeat(22000) }]) {
    const twice = await api(preview, upload("conversations.json",
      JSON.stringify([{ chat_messages: [{ sender: "human", text, content: [{ type: "text", text }], ...extra }] }])));
    assert.deepEqual(rows(twice), [["preference", "I prefer tea."]]);
  }
  // Only a text that is read replaces the content.
  for (const unread of ["", [], {}, 7]) {
    const other = await api(preview, upload("conversations.json", JSON.stringify([{ chat_messages: [
      { sender: "human", text: unread, content: [{ type: "text", text: "I prefer tea." }], note: "x".repeat(38000) }] }])));
    assert.deepEqual(rows(other), [["preference", "I prefer tea."]]);
  }
});

test("a review close to its size limit is returned, and a larger one is refused", async () => {
  const { owner: { api } } = await fixture();
  const lines = count => ({ text: Array.from({ length: count }, (_, i) => "\"Note\" " + i + " " + "\\\"".repeat(70)).join("\n") });
  const { items, candidates } = await api(preview, lines(2100));
  assert.equal(items.length, 2100);
  assert.equal(candidates.length, 2100);
  assert.ok(JSON.stringify(items).length > 900000);
  await api(preview, lines(4000), 413);
});

test("many short lines in one JSON list are screened in several steps", async () => {
  const { owner: { api } } = await fixture();
  const text = JSON.stringify(Array.from({ length: 60 }, (_, i) => Array.from({ length: 30 }, (_, j) => "Line " + i + "/" + j).join("\n")));
  assert.equal((await api(preview, { format: "json", text })).items.length, 1800);
});

test("the review and the memories it saves change together or not at all", async () => {
  const { db, owner: { api, token } } = await fixture();
  const { preview_id } = await api(preview, { text: "Short meetings" });
  const body = { preview_id, items: [{ index: 0 }] };
  const remove = db.delete, log = console.error;
  db.delete = function (key) {
    if (key.startsWith("memory_import_preview:")) throw new Error("Storage is gone");
    return remove.call(this, key);
  };
  console.error = () => {};
  const app = new PulseApp(db, { BLASTO_SETUP_CODE: "TEST", BLASTO_INVITE_CODES: "TEST" });
  const failed = await app.fetch(new Request(base + "context/system" + commit, {
    method: "POST", headers: { Authorization: "Bearer " + token }, body: JSON.stringify(body),
  })).catch(() => ({ ok: false }));
  assert.equal(failed.ok, false);
  delete db.delete;
  console.error = log;
  assert.deepEqual((await api()).entries, []);
  assert.equal((await api(commit, body)).imported_count, 1);
  await api(commit, body, 404);
  assert.equal((await api()).entries.length, 1);
});

test("archives with encrypted, unknown or mismatched members are refused", async () => {
  const { owner: { api } } = await fixture();
  const name = ".cursorrules", local = 30 + name.length + "Keep tests".length;
  const altered = change => {
    const file = zip([[name, "Keep tests"]]);
    change(file);
    return api(preview, upload("rules.zip", file), 400);
  };
  assert.equal((await api(preview, upload("rules.zip", zip([[name, "Keep tests"]])))).items.length, 1);
  for (const change of [
    file => file.writeUInt16LE(1, 6),
    file => { file.writeUInt16LE(12, 8); file.writeUInt16LE(12, local + 10); },
    file => file.writeUInt16LE(8, 8),
    file => file.write("x", 30),
    file => file.writeUInt32LE(0, 0),
    file => file.writeUInt32LE(0, local),
    file => file.writeUInt16LE(1, local + 34),
    file => file.writeUInt32LE(5000, local + 20),
    file => file.writeUInt16LE(1, file.length - 18),
    file => file.writeUInt16LE(2, file.length - 14),
    file => file.writeUInt32LE(1, file.length - 10),
  ]) assert.equal((await altered(change)).code, "IMPORT_ARCHIVE_INVALID");
});

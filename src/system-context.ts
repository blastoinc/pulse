// The host owns synchronous KV, Unicode matching, dates, randomness, credentials
// and transport. All admission, merge and projection decisions are Blasto rules.
import {
  ask, bool, constant, list, mapOf, maybe, nullable, num, object, oneOf, str, urlFacts, yes, type Answer,
} from "./blasto-runtime.ts";
import { expireImports, importSelection, makePreview, storePreview, summary } from "./memory-import.ts";
import { RulesFailure } from "./failure.ts";
import { digest, id, type Body, type Config, type User } from "./types.ts";
import { translate } from "./i18n/catalog.ts";
import type { Language } from "./i18n/languages.ts";

const scope = oneOf("user", "global", "all");
const entry = object({
  id: str, content: str, source_service: str, source_ref: str, confidence: num, version: num,
  category: oneOf("background", "interest", "preference", "convention", "project_learning", "goal"),
  active: bool, pinned: bool, updated_at: str, clear_epoch: num, scope: oneOf("user", "global"),
  required: maybe(bool), status: oneOf("approved", "suggested"), updated_by: maybe(str), org_id: maybe(oneOf("default")),
});
type Entry = Answer<typeof entry>;
type Store = {
  revision: number; changes: Record<string, number>; entries: Entry[];
  auto_learn: boolean; clear_epoch: number; cleared_at: string | null;
  observations: string[];
};
const plan = object({
  scope, admin: bool, personal: bool, company: bool, delegate: bool, push: bool, markdown: bool,
  replicate: bool, save_peers: bool, show_entries: bool, page_size: num,
});
const clock = object({
  clear_epoch: num, cleared_at: nullable(str), auto_learn: bool, sweep: oneOf("", "clear", "sweep"),
});
const identity = object({ id: str, ref: str, actor: str });
type Identity = Answer<typeof identity>;
const peers = object({
  core_url: str, vibe_url: str, bots_url: str, pulse_url: str, command_center_url: str,
});
const auth = object({ core: bool, vibe: bool, bots: bool, pulse: bool, command_center: bool });
const peer = oneOf("core", "vibe", "bots", "command_center");
const config = object({
  peers, auth, tokens: object({
    core_token: maybe(str), vibe_token: maybe(str), bots_token: maybe(str), pulse_token: maybe(str), command_center_token: maybe(str),
  }),
  calls: list(object({ name: peer, request: nullable(object({
    url: str, method: oneOf("POST"), redirect: oneOf("manual"), timeout: num,
    headers: object({ "Content-Type": oneOf("application/json"), Authorization: str }),
  })) })),
});
const snapshot = object({
  source_service: oneOf("pulse"), scope, revision: num, user_ref: maybe(str), org_id: maybe(oneOf("default")),
  page_size: num, entries: maybe(oneOf("entries")), clear_epoch: maybe(num), cleared_at: maybe(nullable(str)),
  global_entries: maybe(oneOf("global_entries")), global_clear_epoch: maybe(num), global_cleared_at: maybe(nullable(str)),
});
const report = object({ peer, ok: bool, unsupported: bool });
const responseFields = {
  api_version: oneOf("2026-12-22"), scope, service: oneOf("pulse"), ok: yes, capabilities: list(str),
  revision: num, global_revision: num, can_edit_global: bool, auto_learn: bool, global_auto_learn: bool,
  clear_epoch: num, global_clear_epoch: num, cleared_at: nullable(str), global_cleared_at: nullable(str),
  entries: maybe(oneOf("entries")), entry: maybe(entry), learned: maybe(oneOf("changes")), approved: maybe(oneOf("changes")),
  next_cursor: maybe(nullable(str)),
  forgotten: maybe(yes), merged_count: maybe(num), cleared_count: maybe(num), peers: maybe(peers), peer_auth: maybe(auth),
  multi_user: maybe(bool), global_entries: maybe(oneOf("global_entries")), user_ref: maybe(str), org_id: maybe(oneOf("default")),
  results: maybe(list(report)), peer_status: maybe(mapOf(report)), unsupported_scopes: maybe(list(oneOf("global"))),
};
const response = object(responseFields);
const previewResponse = object({
  ...responseFields, ...summary, expires_at: str, items: oneOf("items"), candidates: oneOf("candidates"),
});
const commitResponse = object({
  ...responseFields, imported_count: num, merged_count: num, skipped_count: num, peers: mapOf(report), results: list(report),
});

const connections = "system_context_peers:default";
const vault = "system_context_credentials:default";
const personalKey = (user: string) => "system_context:" + user;
const companyKey = "system_context_global:default";
const stamp = (value: unknown) => typeof value === "string" ? Date.parse(value) : undefined;
const fold = (s: unknown) => typeof s === "string" ? s.trim().toLowerCase().replace(/\s+/gu, " ") : "";

// Blasto reads at most about a megabyte at a time. Count the bytes of each row
// as JSON, and leave room for the escaping when the host packs a batch.
const encoder = new TextEncoder();
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value) ?? "").length;
function* chunks<T>(rows: T[], limit: number): Generator<{ rows: T[]; size: number }> {
  let batch: T[] = [], size = 0;
  for (const row of rows) {
    const n = bytes(row);
    if (batch.length && (batch.length >= limit || size + n > 300000)) {
      yield { rows: batch, size };
      batch = [];
      size = 0;
    }
    batch.push(row);
    size += n;
  }
  if (batch.length) yield { rows: batch, size };
}

/** Checks the rows of a request or reply in batches. Later rules read only the scopes that were found. */
function inspect(body: Body) {
  const head: Body = { ...body }, counts: Record<string, number> = {};
  for (const key of ["entries", "global_entries"]) {
    if (!(key in body)) continue;
    const rows = body[key];
    if (!Array.isArray(rows)) {
      head[key] = null;
      continue;
    }
    const scopes = new Set<string>();
    for (const batch of chunks(rows, 500))
      for (const found of ask("memory.rows", { rows: batch.size > 400000 ? undefined : batch.rows },
        list(oneOf("global", "user")))) scopes.add(found);
    head[key] = [...scopes];
    counts[key] = rows.length;
  }
  return { head, counts };
}

/** Puts the lists that an answer names in their fields. */
function filled<T extends object>(answer: T, lists: Record<string, object[]>) {
  return Object.fromEntries(Object.entries(answer).map(([key, value]) =>
    ["entries", "global_entries", "learned", "approved", "items", "candidates"].includes(key) ? [key, lists[value as string]] : [key, value]));
}

function configuration(db: SyncKvStorage, env: Config, body: Body = {}) {
  const urls = Object.fromEntries(Object.entries(body.peers ?? {}).map(([k, v]) => [k, urlFacts(v)]));
  return ask("memory.peers", {
    peers: db.get(connections), tokens: db.get(vault), urls, body, issuer: env.CORE_SSO_URL, issued: env.CORE_CONTEXT_SERVICE_TOKEN,
  }, config);
}

// Compare digests, never a user-supplied prefix of a credential. A matched
// service token is handled here before session or Core SSO introspection.
export async function contextPeer(db: SyncKvStorage, req: Request, action: string, body: Body) {
  const authorization = req.headers.get("authorization");
  if (!authorization) return false;
  const supplied = ask("auth.credential", { authorization }, str);
  const tokens = db.get<Record<string, string>>(vault) ?? {};
  const hash = await digest(supplied);
  const checks = await Promise.all(Object.entries(tokens).map(async ([key, value]) =>
    (await digest(value)) === hash ? key.slice(0, -"_token".length) : ""));
  return ask("memory.peer", { matches: checks.filter(Boolean), action, source: body.source_service },
    oneOf("session", "peer")) === "peer";
}

function account(db: SyncKvStorage, user: User | undefined, body: Body, delegate: boolean) {
  const matches = delegate ? Array.from(db.list<User>({ prefix: "user:" }), ([, u]) => u)
    .filter(u => (u.core_sub ?? u.id) === body.user_ref) : [];
  const holder = user ?? matches[0];
  return ask("memory.identity", {
    delegate, count: matches.length, id: holder?.id, sub: holder?.core_sub, peer: !user, source: body.source_service,
  }, identity);
}

// Each operation owns detached snapshots until both scopes and the response
// have passed validation. Never hold a pending write across a network await.
class Tier {
  key: string;
  state: Store;
  changed: Entry[] = [];
  dirty = false;
  positions = new Map<string, number>();
  private texts?: Map<string, Set<number>>;
  scope: Entry["scope"];
  constructor(db: SyncKvStorage, scope: Entry["scope"], user: string) {
    this.scope = scope;
    this.key = scope === "global" ? companyKey : user && personalKey(user);
    const saved = this.key ? db.get<Store>(this.key) : undefined;
    const { sweep, ...defaults } = ask("memory.clock", { scope }, clock);
    this.state = { ...defaults, revision: 0, entries: [], changes: {}, observations: [], ...saved };
    this.state.entries.forEach((e, index) => this.positions.set(e.id, index));
  }
  meta() {
    const { revision, auto_learn, clear_epoch, cleared_at } = this.state;
    return { revision, auto_learn, clear_epoch, cleared_at };
  }
  advance(action: string, body: Body, actor: string, now: string) {
    const { sweep, ...next } = ask("memory.clock", {
      action, scope: this.scope, state: this.meta(), body, now, old_time: stamp(this.state.cleared_at),
      time: stamp(this.scope === "global" ? body.global_cleared_at : body.cleared_at),
    }, clock);
    this.dirty = !!sweep || next.auto_learn !== this.state.auto_learn;
    Object.assign(this.state, next);
    if (sweep) {
      this.state.observations = [];
      this.write(sweep, this.state.entries.map(({ id }) => ({ item: {}, key: id })), actor, next.cleared_at!);
    }
  }
  /** The positions of entries with the same category and text, whatever their case and spacing. */
  private same(category: unknown, content: unknown) {
    const text = fold(content);
    if (!text) return { mark: "", found: undefined };
    if (!this.texts) {
      this.texts = new Map();
      this.state.entries.forEach((e, index) => this.track(e, index));
    }
    const mark = (category === undefined ? constant("memory.category", str) : category) + "\0" + text;
    return { mark, found: this.texts.get(mark) };
  }
  private track(e: Entry, index: number) {
    const mark = e.category + "\0" + fold(e.content);
    const found = this.texts!.get(mark);
    if (found) found.add(index);
    else this.texts!.set(mark, new Set([index]));
  }
  /**
   * Applies one transition to many rows. Rows that could touch the same entry go to
   * different batches, so the result is the same as writing them one after another.
   * Returns the entry that each saved row replaced, if any.
   */
  write(action: string, rows: { item: Body; key?: string }[], actor: string, now: string, options: Body = {}) {
    const { entries } = this.state, replaced: (Entry | undefined)[] = [];
    let batch: object[] = [], size = 0;
    const touched = new Set<string>();
    const flush = () => {
      if (!batch.length) return;
      const { clear_epoch, cleared_at, auto_learn } = this.state;
      const results = ask("memory.write", {
        action, scope: this.scope, actor, now, epoch: clear_epoch, cleared: stamp(cleared_at), enabled: auto_learn,
        explicit: options.explicit, required: options.required, service: options.source_service, rows: batch,
      }, list(nullable(entry)));
      if (results.length !== batch.length) throw new RulesFailure();
      for (const next of results) {
        if (!next) continue;
        const position = this.positions.get(next.id) ?? entries.length, old = entries[position];
        if (this.texts) {
          if (old) this.texts.get(old.category + "\0" + fold(old.content))?.delete(position);
          this.track(next, position);
        }
        entries[position] = next;
        this.positions.set(next.id, position);
        this.state.changes["/" + next.id] = ++this.state.revision;
        this.changed.push(next);
        this.dirty = true;
        replaced.push(old);
      }
      batch = [];
      size = 0;
      touched.clear();
    };
    const facts = ({ item, key }: { item: Body; key?: string }) => {
      const index = this.positions.get(key ?? (item.id as string));
      const { mark, found } = key === undefined ? this.same(item.category, item.content) : { mark: "", found: undefined };
      const matches = [...found ?? []];
      const old = entries[index ?? Math.min(...matches)] as Entry | undefined;
      return {
        marks: [mark, ...[item, old].map(e => typeof e?.id === "string" ? "\0" + e.id : ""),
          old ? old.category + "\0" + fold(old.content) : ""].filter(Boolean),
        row: {
          item, id: id(), old, time: stamp(item.updated_at), old_time: stamp(old?.updated_at),
          forgotten: matches.some(at => !entries[at].active),
        },
      };
    };
    for (const row of rows) {
      let next = facts(row);
      const n = bytes(next.row);
      if (batch.length >= 250 || size + n > 300000 || next.marks.some(mark => touched.has(mark))) {
        flush();
        next = facts(row);
      }
      batch.push(next.row);
      size += n;
      for (const mark of next.marks) touched.add(mark);
    }
    flush();
    return replaced;
  }
  save(db: Pick<SyncKvStorage, "put">) {
    if (this.dirty && this.key) db.put(this.key, this.state);
  }
  visible(action: string, admin = false, query: Body = {}, peer = false, stored = this.state.entries) {
    const rows: Entry[] = [], search = fold(query.q);
    for (const { rows: entries } of chunks(stored, 250)) {
      const matches = entries.map(e => fold(e.content).includes(search) ? "yes" : "no");
      rows.push(...ask("memory.visible", { action, admin, query, peer, scope: this.scope, entries, matches }, list(entry)));
    }
    return rows;
  }
}

function stores(db: SyncKvStorage, user: string) {
  return { user: new Tier(db, "user", user), global: new Tier(db, "global", user) };
}
type Stores = ReturnType<typeof stores>;
/** Applies all writes of one step, or none of them. */
type Save = (work: (store: Pick<SyncKvStorage, "put" | "delete">) => void) => void;

export function contextEntries(db: SyncKvStorage, user: User) {
  const tiers = stores(db, user.id);
  return [...tiers.global.visible("prompt"), ...tiers.user.visible("prompt")];
}

function merge(tiers: Stores, data: Body, actor: string, now: string, personal: boolean, company: boolean) {
  const { entries, global_entries, ...clocks } = data;
  const rows = (value: unknown) => ((value ?? []) as Body[]).map(item => ({ item }));
  if (personal) {
    tiers.user.advance("sync", clocks, actor, now);
    tiers.user.write("sync", rows(entries).filter(({ item }) => item.scope !== "global"), actor, now);
  }
  if (company) {
    tiers.global.advance("sync", clocks, actor, now);
    tiers.global.write("sync", [...rows(entries).filter(({ item }) => item.scope === "global"), ...rows(global_entries)], actor, now);
  }
}

/** The stored rows of one page, personal first, and the cursor of the page after it. */
function pageOf(tiers: Stores, personal: boolean, company: boolean, cursor: unknown, limit: number) {
  const user = personal ? tiers.user.state.entries : [], global = company ? tiers.global.state.entries : [];
  const rows = [...user, ...global], from = Number(cursor) || 0;
  const { start, end, next } = ask("memory.page", {
    cursor, limit, total: rows.length, sizes: rows.slice(from, from + 1000).map(bytes),
  }, object({ start: num, end: num, next: nullable(str) }));
  const split = Math.min(Math.max(start, user.length), end);
  return { user: rows.slice(start, split), global: rows.slice(split, end), next };
}

/** Everything to send to a peer, one request at a time. Most stores fit in the first. */
function outgoing(tiers: Stores, ref: string, selected: Answer<typeof scope>) {
  const head = ask("memory.snapshot", {
    scope: selected, ref, user: tiers.user.meta(), global: tiers.global.meta(),
  }, snapshot);
  const pages: Body[] = [];
  let cursor: string | null = "";
  do {
    const page = pageOf(tiers, selected !== "global", selected !== "user", cursor, head.page_size);
    pages.push(filled(head, {
      entries: tiers.user.visible("sync", false, {}, false, page.user),
      global_entries: tiers.global.visible("sync", false, {}, true, page.global),
    }));
    cursor = page.next;
  } while (cursor);
  return { scope: head.scope, pages, rest: filled(head, { entries: [], global_entries: [] }) };
}

// What the rules read from a reply. An older peer adds copies of its entries under other names.
const replyFields = ["ok", "source_service", "user_ref", "org_id", "capabilities", "unsupported_scopes", "next_cursor",
  "entries", "clear_epoch", "cleared_at", "global_entries", "global_clear_epoch", "global_cleared_at"];

async function exchange(
  db: SyncKvStorage, identity: Identity, providers: Answer<typeof config>, data: ReturnType<typeof outgoing>,
) {
  return Promise.all(providers.calls.map(async ({ name, request }) => {
    const failed = { peer: name, ok: false, unsupported: false };
    if (!request) return failed;
    try {
      const { url, timeout, ...init } = request;
      let cursor = "", report = failed;
      // Send every page, then read on while the peer has more. A peer without
      // pages answers each request with all it has, which merges the same way.
      for (let round = 0; ; round++) {
        const payload = { ...(data.pages[round] ?? data.rest), ...(cursor && { cursor }) };
        const result = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout), body: JSON.stringify(payload) });
        const reply = result.ok && await result.json<Body>();
        if (!reply) return failed;
        const body = Object.fromEntries(replyFields.filter(key => key in reply).map(key => [key, reply[key]]));
        const { head, counts } = inspect(body);
        const { ok, unsupported, personal, company, again, cursor: next } = ask("memory.reply", {
          body: head, counts, scope: data.scope, ref: identity.ref, owner: identity.id === db.get("owner"),
          cursor, round, left: data.pages.length - round - 1,
        }, object({ ok: bool, unsupported: bool, personal: bool, company: bool, again: bool, cursor: str }));
        if (personal || company) {
          // Re-read after the network call. A concurrent edit or clear wins
          // by exactly the same merge rule as an inbound peer request.
          const tiers = stores(db, identity.id);
          merge(tiers, body, "peer:" + name, new Date().toISOString(), personal, company);
          tiers.user.save(db);
          tiers.global.save(db);
        }
        report = { peer: name, ok, unsupported: report.unsupported || unsupported };
        if (!again) return report;
        cursor = next;
      }
    } catch (error) {
      if (error instanceof RulesFailure) throw error;
      return failed;
    }
  }));
}

export async function autoLearn(db: SyncKvStorage, user: User, event: {
  category: "interest" | "project_learning"; content: string; source_ref: string;
}, env: Config) {
  const hash = await digest(fold(event.content));
  const tiers = stores(db, user.id);
  const observations = tiers.user.state.observations;
  const decision = ask("memory.event", {
    ...event, seen: observations.includes(hash), personal: tiers.user.state.auto_learn, company: tiers.global.state.auto_learn,
  }, object({ observe: bool, personal: bool, company: bool }));
  if (decision.observe) {
    tiers.user.state.observations = [...observations.slice(-255), hash];
    tiers.user.dirty = true;
  }
  const now = new Date().toISOString();
  if (decision.personal) tiers.user.write("auto", [{ item: event }], user.id, now);
  if (decision.company) tiers.global.write("auto", [{ item: event }], user.id, now);
  tiers.user.save(db);
  tiers.global.save(db);
  if (tiers.user.changed.length || tiers.global.changed.length) {
    const providers = configuration(db, env);
    if (providers.calls.length) {
      const who = account(db, user, {}, false);
      const selected = tiers.global.changed.length ? tiers.user.changed.length ? "all" : "global" : "user";
      await exchange(db, who, providers, outgoing(tiers, who.ref, selected));
    }
  }
}

export async function systemContext(
  db: SyncKvStorage, user: User | undefined, action: string, key: string,
  url: URL, body: Body, lang: Language, env: Config,
  policy: { headers: Record<string, string>; markdown: Record<string, string> }, save: Save,
) {
  const query = Object.fromEntries(url.searchParams);
  const peer = !user;
  // Keep upload bytes and submitted edits out of the routing and peer rules.
  const importing = action === "preview" || action === "commit";
  const { head, counts } = inspect(importing ? { scope: body.scope, sync: body.sync } : body);
  const request = ask("memory.plan", { action, role: user?.role, peer, query, body: head, counts }, plan);
  const who = account(db, user, body, request.delegate);
  const providers = configuration(db, env, action === "settings" ? body : {});
  let tiers = stores(db, who.id);
  const selected = request.scope === "global" ? tiers.global : tiers.user;
  const now = new Date().toISOString();
  let preview: Awaited<ReturnType<typeof makePreview>> | undefined;
  let commit: ReturnType<typeof importSelection> | undefined;
  let merged = 0;
  if (importing || action === "list") expireImports(db);
  switch (action) {
    case "preview": {
      const matchKey = (row: { category: string; content: string }) => row.category + ":" + fold(row.content);
      const matches = new Map(selected.state.entries.map(row => [matchKey(row), row]));
      preview = await makePreview(body, who.id, selected.scope, request.admin, row => matches.get(matchKey(row)));
      break;
    }
    case "commit": {
      commit = importSelection(db, who.id, selected.scope, body);
      merged = selected.write("learn", commit.entries.map(item => ({ item })), who.actor, now, { explicit: true })
        .filter(old => old?.active).length;
      break;
    }
    case "learn": {
      const rows = (body.entries ?? []) as Body[];
      const first = body.entry ? [body.entry as Body] : rows.length ? [] : [body];
      selected.write(action, [...first, ...rows].map(item => ({ item })), who.actor, now, body);
      break;
    }
    case "pin":
    case "edit":
    case "forget":
      selected.write(action, [{ item: body, key }], who.actor, now);
      break;
    case "clear":
      selected.advance(action, body, who.actor, now);
      break;
    case "settings":
      tiers.user.advance(action, body, who.actor, now);
      tiers.global.advance(action, body, who.actor, now);
      break;
    case "approve": {
      const wanted = new Set(body.ids as string[]);
      tiers.global.write(action, tiers.global.state.entries.filter(e => wanted.has(e.id))
        .map(e => ({ item: {}, key: e.id })), who.actor, now);
      break;
    }
    case "sync":
      merge(tiers, body, who.actor, now, request.personal, request.company);
      break;
  }
  const changes = [...tiers.user.changed, ...tiers.global.changed];
  const results: Answer<typeof report>[] = [];
  const view = () => {
    const { page_size } = request;
    const page = page_size ? pageOf(tiers, request.personal, request.company, body.cursor ?? "", page_size) : undefined;
    const shared = request.show_entries && request.company
      ? tiers.global.visible(action, request.admin, query, peer, page?.global) : [];
    const personal = request.show_entries && request.personal
      ? tiers.user.visible(action, request.admin, query, peer, page?.user) : [];
    const facts = {
      action, ...request, user: tiers.user.meta(), global: tiers.global.meta(), ref: who.ref,
      entry: changes[0], changed: changes.length, results, peers: providers.peers, auth: providers.auth, next: page?.next,
      users: action === "list" ? Array.from(db.list({ prefix: "user:", limit: 2 })).length : undefined,
      preview: preview?.preview, merged, skipped: commit?.skipped,
    };
    const answer = preview ? ask("memory.response", facts, previewResponse)
      : commit ? ask("memory.response", facts, commitResponse) : ask("memory.response", facts, response);
    const entries = action === "sync" ? personal : [...shared, ...personal];
    return { entries, answer: filled(answer, { entries, global_entries: shared, changes, ...preview?.lists }) };
  };
  let result = view();
  if (request.markdown) {
    const blocks = (["global", "user"] as const).map(tier => {
      const title = translate(lang, tier === "global" ? "contextCompany" : "contextPersonal");
      const entries = result.entries.filter(row => row.scope === tier);
      const batches: string[] = [];
      for (let start = 0; start < entries.length; start += 100)
        batches.push(ask("memory.markdown", { entries: entries.slice(start, start + 100), title, first: !start }, str));
      return batches.join("\n");
    });
    return new Response(blocks.filter(Boolean).join("\n\n") + "\n", { headers: { ...policy.headers, ...policy.markdown } });
  }
  // An import uses up its review in the same transaction, so nobody can save it
  // twice, not even after a crash between the two writes.
  save(store => {
    tiers.user.save(store);
    tiers.global.save(store);
    if (preview) storePreview(store, preview.key, preview.record);
    if (commit) storePreview(store, commit.key);
  });
  if (request.save_peers) {
    db.put(connections, providers.peers);
    db.put(vault, providers.tokens);
  }
  if (providers.calls.length && (request.push || (changes.length && request.replicate))) {
    results.push(...await exchange(db, who, providers, outgoing(tiers, who.ref, request.scope)));
    tiers = stores(db, who.id);
    result = view();
  }
  return Response.json(result.answer, { headers: policy.headers });
}

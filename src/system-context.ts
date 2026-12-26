// The host owns synchronous KV, Unicode matching, dates, randomness, credentials
// and transport. All admission, merge and projection decisions are Blasto rules.
import {
  ask, bool, list, mapOf, maybe, nullable, num, object, oneOf, str, urlFacts, yes, type Answer,
} from "./blasto-runtime.ts";
import { candidate, expireImports, importSelection, legacyCandidate, makePreview, storePreview, summary } from "./memory-import.ts";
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
  replicate: bool, save_peers: bool, show_entries: bool,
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
  entries: maybe(list(entry)), clear_epoch: maybe(num), cleared_at: maybe(nullable(str)),
  global_entries: maybe(list(entry)), global_clear_epoch: maybe(num), global_cleared_at: maybe(nullable(str)),
});
const report = object({ peer, ok: bool, unsupported: bool });
const responseFields = {
  api_version: oneOf("2026-12-22"), scope, service: oneOf("pulse"), ok: yes, capabilities: list(str),
  revision: num, global_revision: num, can_edit_global: bool, auto_learn: bool, global_auto_learn: bool,
  clear_epoch: num, global_clear_epoch: num, cleared_at: nullable(str), global_cleared_at: nullable(str),
  entries: maybe(list(entry)), entry: maybe(entry), learned: maybe(list(entry)), approved: maybe(list(entry)),
  forgotten: maybe(yes), merged_count: maybe(num), cleared_count: maybe(num), peers: maybe(peers), peer_auth: maybe(auth),
  multi_user: maybe(bool), global_entries: maybe(list(entry)), user_ref: maybe(str), org_id: maybe(oneOf("default")),
  results: maybe(list(report)), peer_status: maybe(mapOf(report)), unsupported_scopes: maybe(list(oneOf("global"))),
};
const response = object(responseFields);
const previewResponse = object({
  ...responseFields, ...summary, expires_at: str, items: list(candidate), candidates: list(legacyCandidate),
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
      for (const old of this.state.entries) this.write(sweep, {}, actor, next.cleared_at!, old.id);
    }
  }
  write(action: string, item: Body, actor: string, now: string, key?: string, options: Body = {}) {
    const index = this.positions.get(key ?? (item.id as string));
    const { entries, clear_epoch, cleared_at, auto_learn } = this.state;
    const content = fold(item.content);
    const category = content && ask("memory.category", { category: item.category }, str);
    const matches = !key && content
      ? entries.filter(e => e.category === category && fold(e.content) === content) : [];
    const old = index === undefined ? matches[0] : entries[index];
    const next = ask("memory.write", {
      action, scope: this.scope, item, actor, now, id: id(), old, epoch: clear_epoch, cleared: stamp(cleared_at),
      time: stamp(item.updated_at), old_time: stamp(old?.updated_at), enabled: auto_learn,
      explicit: options.explicit, required: options.required, service: options.source_service,
      forgotten: matches.some(e => !e.active),
    }, nullable(entry));
    if (!next) return;
    const position = this.positions.get(next.id) ?? entries.length;
    entries[position] = next;
    this.positions.set(next.id, position);
    this.state.changes["/" + next.id] = ++this.state.revision;
    this.changed.push(next);
    this.dirty = true;
    return old;
  }
  save(db: SyncKvStorage) {
    if (this.dirty && this.key) db.put(this.key, this.state);
  }
  visible(action: string, admin = false, query: Body = {}, peer = false) {
    const rows: Entry[] = [], search = fold(query.q);
    for (let start = 0; start < this.state.entries.length; start += 100) {
      const entries = this.state.entries.slice(start, start + 100);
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

export function contextEntries(db: SyncKvStorage, user: User) {
  const tiers = stores(db, user.id);
  return [...tiers.global.visible("prompt"), ...tiers.user.visible("prompt")];
}

function merge(tiers: Stores, data: Body, actor: string, now: string, personal: boolean, company: boolean) {
  if (personal) tiers.user.advance("sync", data, actor, now);
  if (company) tiers.global.advance("sync", data, actor, now);
  for (const row of (data.entries ?? []) as Body[]) {
    if (row.scope === "global") {
      if (company) tiers.global.write("sync", row, actor, now);
    } else if (personal) tiers.user.write("sync", row, actor, now);
  }
  if (company) for (const row of (data.global_entries ?? []) as Body[]) tiers.global.write("sync", row, actor, now);
}

function outgoing(tiers: Stores, ref: string, selected: Answer<typeof scope>) {
  return ask("memory.snapshot", {
    scope: selected, ref, user: tiers.user.meta(), global: tiers.global.meta(),
    entries: tiers.user.visible("sync"), global_entries: tiers.global.visible("sync", false, {}, true),
  }, snapshot);
}

async function exchange(
  db: SyncKvStorage, identity: Identity, providers: Answer<typeof config>, data: Answer<typeof snapshot>,
) {
  return Promise.all(providers.calls.map(async ({ name, request }) => {
    const failed = { peer: name, ok: false, unsupported: false };
    if (!request) return failed;
    try {
      const { url, timeout, ...init } = request;
      const result = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout), body: JSON.stringify(data) });
      const body = result.ok && await result.json<Body>();
      if (!body) return failed;
      const { ok, unsupported, personal, company } = ask("memory.reply", {
        body, scope: data.scope, ref: identity.ref, owner: identity.id === db.get("owner"),
      }, object({ ok: bool, unsupported: bool, personal: bool, company: bool }));
      if (personal || company) {
        // Re-read after the network call. A concurrent edit or clear wins
        // by exactly the same merge rule as an inbound peer request.
        const tiers = stores(db, identity.id);
        merge(tiers, body, "peer:" + name, new Date().toISOString(), personal, company);
        tiers.user.save(db);
        tiers.global.save(db);
      }
      return { peer: name, ok, unsupported };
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
  if (decision.personal) tiers.user.write("auto", event, user.id, now);
  if (decision.company) tiers.global.write("auto", event, user.id, now);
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
  policy: { headers: Record<string, string>; markdown: Record<string, string> },
) {
  const query = Object.fromEntries(url.searchParams);
  const peer = !user;
  // Keep upload bytes and submitted edits out of the routing and peer rules.
  const importing = action === "preview" || action === "commit";
  const fields = importing ? { scope: body.scope, sync: body.sync } : body;
  const request = ask("memory.plan", { action, role: user?.role, peer, query, body: fields }, plan);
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
      for (const item of commit.entries) {
        const old = selected.write("learn", item, who.actor, now, undefined, { explicit: true });
        if (old?.active) merged++;
      }
      break;
    }
    case "learn": {
      const rows = (body.entries ?? []) as Body[];
      if (body.entry) selected.write(action, body.entry as Body, who.actor, now, undefined, body);
      else if (!rows.length) selected.write(action, body, who.actor, now, undefined, body);
      for (const item of rows) selected.write(action, item, who.actor, now, undefined, body);
      break;
    }
    case "pin":
    case "edit":
    case "forget":
      selected.write(action, body, who.actor, now, key);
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
      for (const e of tiers.global.state.entries)
        if (wanted.has(e.id)) tiers.global.write(action, {}, who.actor, now, e.id);
      break;
    }
    case "sync":
      merge(tiers, body, who.actor, now, request.personal, request.company);
      break;
  }
  const changes = [...tiers.user.changed, ...tiers.global.changed];
  const results: Answer<typeof report>[] = [];
  const view = () => {
    const shared = request.show_entries && request.company ? tiers.global.visible(action, request.admin, query, peer) : [];
    const personal = request.show_entries && request.personal ? tiers.user.visible(action, request.admin, query, peer) : [];
    const facts = {
      action, ...request, user: tiers.user.meta(), global: tiers.global.meta(), ref: who.ref,
      entries: action === "sync" ? personal : [...shared, ...personal], global_entries: action === "sync" ? shared : undefined,
      users: action === "list" ? Array.from(db.list({ prefix: "user:", limit: 2 })).length : undefined,
      entry: changes[0], changes: action === "learn" || action === "approve" ? changes : undefined,
      changed: changes.length, results, peers: providers.peers, auth: providers.auth,
    };
    if (preview) return ask("memory.response", { ...facts, preview: preview.preview, items: preview.record.items }, previewResponse);
    if (commit) return ask("memory.response", { ...facts, merged, skipped: commit.skipped }, commitResponse);
    return ask("memory.response", facts, response);
  };
  let result = view();
  if (request.markdown) {
    const blocks = (["global", "user"] as const).map(tier => {
      const title = translate(lang, tier === "global" ? "contextCompany" : "contextPersonal");
      const entries = result.entries!.filter(row => row.scope === tier);
      const batches: string[] = [];
      for (let start = 0; start < entries.length; start += 100)
        batches.push(ask("memory.markdown", { entries: entries.slice(start, start + 100), title, first: !start }, str));
      return batches.join("\n");
    });
    return new Response(blocks.filter(Boolean).join("\n\n") + "\n", { headers: { ...policy.headers, ...policy.markdown } });
  }
  tiers.user.save(db);
  tiers.global.save(db);
  if (preview) storePreview(db, preview.key, preview.record);
  if (commit) storePreview(db, commit.key);
  if (request.save_peers) {
    db.put(connections, providers.peers);
    db.put(vault, providers.tokens);
  }
  if (providers.calls.length && (request.push || (changes.length && request.replicate))) {
    results.push(...await exchange(db, who, providers, outgoing(tiers, who.ref, request.scope)));
    tiers = stores(db, who.id);
    result = view();
  }
  return Response.json(result, { headers: policy.headers });
}

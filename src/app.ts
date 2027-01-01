import { readImport } from "./memory-import.ts";
import { contextEntries, contextPeer, systemContext } from "./system-context.ts";
import {
  ask, bool, constant, copy, either, errorStatus, flags, list as listOf, mapOf, maybe, no, nullable, num, object, oneOf, pack, str, urlFacts, yes,
  discovery, type Answer,
} from "./blasto-runtime.ts";
import { refuse, RulesFailure } from "./failure.ts";
import { cors as localCors, homeOrigin, sessionCookie } from "./local.ts";
import { appVersion, articles, helpAnswer, helpRequest } from "./help.ts";
import { Auth, address, profile, publicUser } from "./auth.ts";
import { Client, endpoint, refusal, refuse as refuseSignup, SignupError } from "./core_client.ts";
import {
  STATE_COOKIE,
  coreOrigin,
  handleBackchannelLogout,
  handleCallback,
  startLogin,
} from "./core-sso.ts";
import {
  bundle,
  input,
  recorded,
  markdown,
  opportunity,
  researchRun,
  section,
  stress,
  worksheet,
} from "./research.ts";
import { contextPrompt, prioritized, remember, researchPrefill } from "./memory-research.ts";
import { collectFeeds } from "./feeds.ts";
import {
  Failure,
  type Config,
  type Session,
  type User,
  type Opportunity,
  type ResearchRun,
  type PlanningWorksheet,
  type ProjectShare,
  type Settings,
  type Body,
} from "./types.ts";
import {
  MigrationEngine,
  capabilities,
  version,
  type Transaction,
} from "./migrations.ts";
import {
  DEFAULT_LANGUAGE,
  languageFromAcceptLanguage,
  type Language,
} from "./i18n/languages.ts";
import { render, translate } from "./i18n/catalog.ts";
import { reportIncident, trustRoute, TrustFailure } from "./trust.ts";
import { appSwitcher, appIcon } from "./switcher.ts";
import { profileTheme, themePreference } from "./theme.ts";
import { html } from "./ui.ts";
import { assetLinks, pageAsset } from "./assets.ts";
import { databaseSetup } from "./storage_options.ts";
import { verifyTurnstile } from "./turnstile.ts";

// The rules in blasto/routes.blasto choose one of these actions. This module does the storage and network work.
const target = object({
  kind: str, key: str, sub: str, body: bool, write: bool, report: bool,
  action: oneOf(
    "memory.list", "memory.export", "memory.learn", "memory.settings", "memory.clear", "memory.sync",
    "memory.approve", "memory.forget", "memory.pin", "memory.edit", "memory.preview", "memory.commit", "memory.missing",
    "preflight", "icon", "asset", "page", "bootstrap", "health", "capabilities",
    "sso.login", "sso.callback", "sso.logout", "sso.missing",
    "waitlist", "auth.setup", "auth.register", "auth.login", "auth.logout", "auth.forgot-password", "auth.reset-password",
    "session", "switcher", "theme.read", "theme.save", "theme.missing", "trust", "recovery.status", "recovery.list",
    "recovery.run", "recovery.snapshot", "recovery.rollback", "recovery.report", "recovery.missing", "me", "docs", "help",
    "settings.read", "settings.save", "license", "walkthrough", "runs.list", "runs.create", "run.read", "run.stress",
    "run.missing", "shares.list", "shares.create", "shares.missing", "opps.list", "opps.create", "opp.read", "opp.update",
    "opp.delete", "opp.send", "opp.stress", "opp.missing", "sheets.list", "sheets.create", "sheet.read", "sheet.update",
    "sheet.export", "sheet.missing", "missing",
  ),
});
type Target = Answer<typeof target>;
const settingsShape = object({
  core_url: str, vibe_url: str, email_notifications: bool,
});
const healthShape = object({
  ok: yes, service: oneOf("blasto-pulse"), api_version: str, capabilities: listOf(str), schema_version: num,
  safe_mode: bool, last_known_good_snapshot: nullable(str), recovery_status: oneOf("healthy", "running", "safe_mode"),
  watchdog: object({ crashes: num, threshold: num, window_ms: num }), recovery_api_version: str,
});
const capabilitiesShape = object({
  service: oneOf("blasto-pulse"), capabilities: mapOf(either(bool, either(listOf(str), listOf(section)))),
});
/** The fixed answer for older apps that still ask about a license. */
const licenseView = () => constant("route.license", object({
  ok: yes, mode: oneOf("free"), valid: yes, status: oneOf("active"), plan: oneOf("community"), is_comped: no, is_trial: no,
  trial_days_remaining: nullable(num), expires_at: nullable(str), entitlements: object({ products: listOf(str) }),
  grace_until: nullable(str),
  license: object({ source: oneOf("local"), status: oneOf("active"), expires_at: nullable(str) }),
}));
const policy = () => constant("route.policy", object({
  api_version: str, headers: mapOf(str), cors: mapOf(str), markdown: mapOf(str), login_path: str, theme_path: str,
}));

function json(body: object, status = 200, cookie?: string) {
  const { api_version, headers } = policy();
  return Response.json({ api_version, ...body }, {
    status, headers: { ...headers, ...(cookie ? { "Set-Cookie": cookie } : {}) },
  });
}
function open(response: Response) {
  for (const [key, val] of Object.entries(policy().cors)) response.headers.set(key, val);
  return response;
}
const missing = () => new Failure(404, "Not found");
export class PulseApp {
  db: SyncKvStorage;
  auth: Auth;
  client: Client;
  engine: MigrationEngine;
  private ready: Promise<void>;
  private writing = 0;
  constructor(
    db: SyncKvStorage,
    env: Config = {},
    transaction?: Transaction,
  ) {
    this.db = db;
    this.engine = new MigrationEngine(db, transaction);
    this.client = new Client(env);
    this.auth = new Auth(db, this.client);
    this.ready = this.engine.boot(!!transaction).then(async (incidents) => {
      if (!incidents) return;
      const owner = this.list<User>("user:").find(u => u.id === db.get("owner"));
      if (owner) {
        for (let i = 0; i < incidents; i++)
          await this.incident(owner, "invariant");
      }
    });
  }
  private incident(user: User, signal: "error" | "invariant") {
    return reportIncident(this.connection(user), signal);
  }
  private connection(user: User, sid?: string) {
    const core = this.preferences(user.workspace_id).core_url || endpoint(this.client.env.CORE_URL);
    const issuer = coreOrigin(this.client.env);
    if (sid && ask("workspace.sso", { issuer, origin: issuer, core }, bool))
      return { origin: issuer, token: sid, bot_id: "" };
  }
  list<T>(prefix: string) {
    return Array.from(this.db.list<T>({ prefix }), ([, v]) => v);
  }
  async fetch(req: Request) {
    let lang: Language = DEFAULT_LANGUAGE;
    let route: Target | undefined;
    try {
      lang = languageFromAcceptLanguage(req.headers.get("Accept-Language")) ?? lang;
      route = ask("route.dispatch", { method: req.method, path: new URL(req.url).pathname }, target);
      if (route.action === "preflight") return new Response(null, { status: 204, headers: policy().cors });
      await this.ready;
      const origin = req.headers.get("origin");
      ask("route.admit", {
        method: req.method, action: route.action, write: route.write, safe: this.engine.safe, locked: this.engine.locked,
        origin, self: new URL(req.url).origin, trusted: !!origin && !!localCors(req, this.client.env),
      }, yes);
      if (route.write) this.writing++;
      try {
        return await this.route(req, route, lang);
      } finally {
        if (route.write) this.writing--;
      }
    } catch (error) {
      try {
        return await this.problem(req, route, error, lang);
      } catch {
        return refuse(lang);
      }
    }
  }
  /** Turn any failure into the error envelope of its route. */
  private async problem(req: Request, route: Target | undefined, e: unknown, lang: Language) {
    if (!route || e instanceof RulesFailure) return refuse(lang);
    const signup = e instanceof SignupError, trust = e instanceof TrustFailure;
    if (e instanceof Failure) {
      if (!signup && route.kind !== "waitlist")
        lang = (await Auth.lookup(this.db, req, true))?.preferred_language ?? lang;
    } else {
      if (route.report && route.kind !== "waitlist") {
        const user = await this.auth.current(req).catch(() => undefined);
        if (user) await this.incident(user, "error");
      }
      console.error(
        "Unexpected Blasto Pulse error",
        e instanceof Error ? e.name : "unknown",
      );
    }
    const { status, body, retry, cors, system } = ask("route.problem", {
      kind: route.kind, lang, source: signup ? "signup" : trust ? "trust" : e instanceof Failure ? "failure" : "unknown",
      status: e instanceof Failure ? e.status : undefined, message: e instanceof Failure ? e.message : undefined,
      code: trust ? e.code : undefined, retry: signup ? e.retryAfter : undefined,
    }, object({
      status: errorStatus, body: mapOf(either(bool, copy)), retry: maybe(str), cors: maybe(bool), system: maybe(bool),
    }));
    const response = json({
      ...Object.fromEntries(Object.entries(body).map(([key, item]) =>
        [key, typeof item === "boolean" ? item : render(lang, item)])),
      ...(trust ? e.details : {}),
      ...(system ? { api_version: version, capabilities } : {}),
    }, status);
    if (retry) response.headers.set("Retry-After", retry);
    return cors ? open(response) : response;
  }
  private capabilities(req: Request) {
    const { env } = this.client;
    return ask("route.capabilities", {
      extra: capabilities, sso: !!coreOrigin(env), owned: !!this.db.get("owner"), local: env.BLASTO_LOCAL_MODE,
      url: urlFacts(req.url), invite_codes: env.BLASTO_INVITE_CODES,
    }, capabilitiesShape);
  }
  private async page(req: Request, lang: Language, error?: Failure) {
    // Only the language is needed, so this skips the check with Core.
    const u = await Auth.lookup(this.db, req, true);
    lang = u?.preferred_language ?? lang;
    const { client: { env } } = this, sso = !!coreOrigin(env);
    // A live Pulse session loads the app. Otherwise try Core once, unless this visit must show the card.
    if (!error && ask("sso.enter", {
      sso, signed: !!u, cookie: req.headers.get("cookie") ?? "",
    }, oneOf("page", "silent")) === "silent")
      return startLogin(req, env, true);
    const { site_key, headers } = ask("route.page", { lang, site: env.TURNSTILE_SITE_KEY },
      object({ site_key: str, headers: mapOf(str) }));
    return new Response(html(await assetLinks(), this.capabilities(req).capabilities, lang, u?.preferred_language,
      sso ? policy().login_path : "", error?.message, site_key, appSwitcher(env, u, sso, req.url)), {
      status: error?.status ?? 200, headers,
    });
  }
  private async sso(req: Request, action: Target["action"], lang: Language) {
    const env = this.client.env;
    if (!coreOrigin(env) || action === "sso.missing") throw missing();
    if (action === "sso.login") return startLogin(req, env);
    if (action === "sso.logout") return json(await handleBackchannelLogout(req, this.db, env));
    try {
      return await handleCallback(req, this.db, env);
    } catch (e) {
      if (!(e instanceof Failure) || e instanceof RulesFailure) throw e;
      // People see this response in a browser, so explain it on the sign-in page.
      const response = await this.page(req, lang, e);
      response.headers.append("Set-Cookie", sessionCookie(req, env, STATE_COOKIE, "", 0, true));
      return response;
    }
  }
  /** Read a JSON object from the request within the limit for its route. */
  private async body(req: Request, { kind, action }: Target): Promise<Body> {
    const raw = await req.text();
    // Check the size first. Parsing or packing a huge body could fail before the rules refuse it.
    ask("route.body", { kind, action, length: raw.length, valid: true }, yes);
    let b: Body | null = {};
    if (raw) {
      try { b = JSON.parse(raw); } catch { b = null; }
    }
    ask("route.body", {
      kind, action, length: raw.length, valid: !!pack(b), fields: Object.keys(b ?? {}).length,
    }, yes);
    return b!;
  }
  private async route(req: Request, at: Target, lang: Language): Promise<Response> {
    const url = new URL(req.url), { kind, action, key } = at, { db, engine } = this, env = this.client.env;
    if (action === "icon") return appIcon(url.pathname);
    if (action === "asset") return pageAsset(req);
    if (action === "page") return this.page(req, lang);
    if (action === "health")
      return json(ask("route.health", {
        discovery: pack(discovery), engine: pack(engine.health()), recovery_version: version,
        asked: req.headers.get("X-API-Version"),
      }, healthShape));
    if (action === "capabilities")
      return json(this.capabilities(req));
    if (action.startsWith("sso.")) return this.sso(req, action, lang);
    if (action === "waitlist") refuseSignup(ask("route.waitlist", {}, object({ error: refusal })).error);
    const b = at.body ? await this.body(req, at) : {};
    if (action.startsWith("auth.")) {
      const name = action.slice("auth.".length);
      await verifyTurnstile(b["cf-turnstile-response"], env, req, name);
      const { cookie, wait, ...result } = await this.auth.action(name, b, req, lang);
      const response = json(result, 200, cookie);
      if (wait) response.headers.append("Set-Cookie", wait);
      return response;
    }
    if (kind === "memory" && await contextPeer(db, req, action, b))
      return this.memory(undefined, at, url, b, lang);
    const u = await this.auth.current(req);
    const sso = !!coreOrigin(env);
    if (action === "session")
      return json(ask("auth.view", { sso, user: u && pack(profile(u)) }, object({
        authenticated: bool, user: nullable(publicUser), sso_enabled: bool, sso_login_url: str,
      })));
    const session = db.get<Session>(await Auth.key(req) || "session:");
    const gate = ask("route.gate", {
      action, kind, sso, method: req.method, reads: req.method === "GET", owner: db.get("owner"), writing: this.writing,
      expected: req.headers.get("X-Pulse-User"), fields: Object.keys(b),
      user: u && pack({ id: u.id, role: u.role, email: u.email, revision: u.revision }),
      session: session && pack({ email: session.email, revision: session.revision }),
    }, object({ signed: bool, setup_required: maybe(bool) }));
    lang = u?.preferred_language ?? lang;
    if (!gate.signed || !u) {
      const setup_required = !!gate.setup_required;
      return json(
        {
          error: translate(lang, "Sign in required"),
          setup_required,
          ...(setup_required ? { database: databaseSetup(env.STORAGE_BACKEND) } : {}),
        },
        401,
      );
    }
    if (kind === "memory") {
      // File uploads are read only after the session and viewer checks.
      const input = action === "memory.preview" ? await readImport(req) : b;
      return this.memory(u, at, url, input, lang);
    }
    if (action.startsWith("recovery.")) return this.recovery(u, action, b);
    const ws = u.workspace_id;
    const project = (key: string, need: "read" | "edit" | "own" = "read") => {
      const o = db.get<Opportunity>("opp:" + key);
      ask("workspace.access", {
        need, workspace: ws, owner: o?.workspace_id,
        role: o && db.get<ProjectShare>("share:" + o.id + ":" + u.email)?.role,
      }, yes);
      return o!;
    };
    const sheets = () => this.list<PlanningWorksheet>("sheet:").filter((w) => w.opportunity_id === key);
    switch (action) {
      case "switcher":
        return json({ switcher: appSwitcher(env, session, sso, req.url) });
      case "theme.read":
      case "theme.save": {
        const save = action === "theme.save" ? themePreference(b.theme_preference) : undefined;
        return json(await profileTheme(req, env, session?.core_sid, save));
      }
      case "trust": {
        const result = await trustRoute(this.connection(u, session?.core_sid), req.method, url, b);
        return result instanceof Response ? result : json({ ok: true, ...result });
      }
      case "me":
        return json({ user: profile(u), locale: lang });
      // Everything the first view needs, in one answer behind one session check.
      case "bootstrap": {
        const parts = {
          user: () => profile(u), locale: () => lang,
          switcher: () => appSwitcher(env, session, sso, req.url), runs: () => this.runs(ws),
          prefill: () => researchPrefill(contextEntries(db, u)),
        };
        const names = ask("route.bootstrap", {}, listOf(oneOf("user", "locale", "switcher", "runs", "prefill")));
        return json(Object.fromEntries(names.map((name) => [name, parts[name]()])));
      }
      case "docs": {
        const language = this.language(url.searchParams.get("lang") ?? undefined, lang);
        const docs = articles(language);
        return json({
          ok: true, service: "pulse", language, app_version: appVersion,
          categories: [...new Set(docs.map((doc) => doc.category))],
          articles: docs,
        });
      }
      case "help": {
        const language = this.language(b.language, lang, true);
        const request = helpRequest(b, language);
        if (!request) return json({ error: translate(language, "invalidHelp") }, 400);
        const link = this.connection(u, session?.core_sid);
        return json(helpAnswer(request, link ? await this.client.askHelp(link.origin, link.token, request) : null));
      }
      case "settings.read":
      case "settings.save":
        return this.settings(u, lang, action === "settings.save" ? b : undefined);
      case "license":
        return json(licenseView());
      case "walkthrough":
        return json({
          license: licenseView().license,
          database: databaseSetup(env.STORAGE_BACKEND),
          checklist: ask("workspace.checklist", {
            owner: db.get("owner"), settings: pack(this.preferences(ws)), mail: !!env.MAIL,
          }, object({ owner: bool, core: bool, vibe: bool, email: bool, license: bool })),
        });
      case "runs.list":
        return json({ runs: this.runs(ws), prefill: researchPrefill(contextEntries(db, u)) });
      case "runs.create": {
        const data = input(b), settings = this.preferences(ws);
        const feeds = await collectFeeds(settings, data, lang);
        const entries = contextEntries(db, u);
        const context = settings.core_url && contextPrompt(entries,
          [data.industry, data.persona, data.workflow, ...Object.values(data.notes)].join(" "), lang);
        const { source, items, incident } = await this.client.research(data, ws, settings, lang, feeds.items, context);
        if (incident) await this.incident(u, incident);
        const run = researchRun(data, ws, source, items.map((o: Opportunity) => o.id), feeds.items, feeds.notes);
        const opportunities = prioritized(entries, items);
        const learnable = ask("research.learnable", { source, core: settings.core_url }, bool);
        if (!learnable) db.put("research-blocked:" + run.id, true);
        db.put("run:" + run.id, run);
        for (const o of items) {
          o.run_id = run.id;
          db.put("opp:" + o.id, o);
        }
        if (learnable) await remember(db, env, u, "run", run.id, data);
        if (settings.email_notifications)
          await this.client.notify(u.email, items.length, lang, homeOrigin(req, env)).catch(() => console.warn("Notification failed"));
        return json({ run, opportunities }, 201);
      }
      case "run.read":
      case "run.stress":
      case "run.missing": {
        const run = db.get<ResearchRun>("run:" + key);
        ask("workspace.access", { need: "own", workspace: ws, owner: run?.workspace_id }, yes);
        const opportunities: Opportunity[] = run!.opportunity_ids.map((k) => project(k));
        if (action === "run.missing") throw missing();
        if (action === "run.stress") {
          run!.stress_tests = {};
          for (const o of opportunities) {
            o.stress_test = stress(o, lang);
            run!.stress_tests[o.id] = o.stress_test;
            db.put("opp:" + o.id, o);
          }
          db.put("run:" + key, run);
        }
        return json({ run, opportunities: prioritized(contextEntries(db, u), opportunities) });
      }
      case "shares.list":
      case "shares.create":
      case "shares.missing": {
        project(key, "own");
        if (action === "shares.missing") throw missing();
        const prefix = "share:" + key + ":";
        if (action === "shares.create") {
          const email = address(b.email);
          db.put<ProjectShare>(prefix + email, ask("workspace.share", {
            key, email, me: u.email, known: !!db.get("user:" + email), b: pack(b),
          }, object({ project_id: str, email: str, role: oneOf("viewer", "editor") })));
        }
        return json({ shares: this.list<ProjectShare>(prefix) });
      }
      case "opps.list":
        return json({ opportunities: prioritized(contextEntries(db, u), this.search(u, url.searchParams)) });
      case "opps.create": {
        const o = opportunity(b, ws, undefined, lang);
        db.put("opp:" + o.id, o);
        await remember(db, env, u, "save", o.id, o, { promoted: b.promoted });
        return json({ opportunity: o }, 201);
      }
      case "opp.read":
        return json({ opportunity: project(key) });
      case "opp.missing":
        project(key, req.method === "GET" ? "read" : "edit");
        throw missing();
      case "opp.send": {
        const o = project(key, "own"), run = this.runOf(o), settings = this.preferences(ws);
        const context = contextPrompt(contextEntries(db, u),
          [o.title, o.problem, o.target_customer, ...o.tags, run?.industry, run?.workflow].join(" "), lang, { project: o.id });
        try {
          const result = await this.client.send(
            bundle(o, sheets(), run && recorded({ ...run }), lang, context), settings,
            { id: u.id, email: u.email, name: u.name, core_sub: u.core_sub },
          );
          await remember(db, env, u, "send", o.id, o, { run: o.run_id });
          return json(result);
        } catch (e) {
          if (e instanceof Failure && e.status === 502) {
            console.warn(e.message);
            await this.incident(u, "error");
          }
          throw e;
        }
      }
      case "opp.stress": {
        const o = project(key, "edit");
        o.stress_test = stress(o, lang);
        db.put("opp:" + key, o);
        return json({ opportunity: o });
      }
      case "opp.update": {
        const o = project(key, "edit"), run = this.runOf(o);
        const updated = opportunity(b, o.workspace_id, o);
        if (run) {
          delete run.stress_tests?.[key];
          db.put("run:" + run.id, run);
        }
        db.put("opp:" + key, updated);
        await remember(db, env, u, "save", key, updated, { run: o.run_id, promoted: b.promoted });
        return json({ opportunity: updated });
      }
      case "opp.delete": {
        const run = this.runOf(project(key, "own"));
        if (run) {
          run.opportunity_ids = ask("workspace.without", { key, ids: run.opportunity_ids }, listOf(str));
          delete run.stress_tests?.[key];
          db.put("run:" + run.id, run);
        }
        for (const w of sheets()) db.delete("sheet:" + w.id);
        for (const [k] of db.list({ prefix: "share:" + key + ":" }))
          db.delete(k);
        db.delete("opp:" + key);
        return json({ deleted: true });
      }
      case "sheets.list": {
        const all = this.list<PlanningWorksheet>("sheet:");
        const shown = this.visible(all.map((w) => this.access(u, db.get<Opportunity>("opp:" + w.opportunity_id))), ws);
        return json({ worksheets: all.filter((_, i) => shown[i]) });
      }
      case "sheets.create": {
        const o = project(ask("workspace.required", { input: b.opportunity_id }, str), "edit");
        const w = worksheet(o, b);
        db.put("sheet:" + w.id, w);
        await remember(db, env, u, "worksheet", o.id, w, { run: o.run_id, title: o.title });
        return json({ worksheet: w }, 201);
      }
      case "sheet.read":
      case "sheet.export":
      case "sheet.update":
      case "sheet.missing": {
        const w = db.get<PlanningWorksheet>("sheet:" + key);
        // An unknown worksheet has no project, so the access rule answers 404.
        const o = project(w?.opportunity_id ?? "", req.method === "GET" ? "read" : "edit");
        if (action === "sheet.missing") throw missing();
        if (action === "sheet.export")
          return new Response("# " + o.title + "\n\n" + markdown(w!, lang), { headers: policy().markdown });
        if (action === "sheet.read") return json({ worksheet: w, citations: o.citations ?? [], evidence: o.evidence });
        const updated = worksheet(o, b, w!);
        db.put("sheet:" + key, updated);
        await remember(db, env, u, "worksheet", o.id, updated, { run: o.run_id, title: o.title });
        return json({ worksheet: updated });
      }
    }
    throw missing();
  }
  private memory(u: User | undefined, { action, key }: Target, url: URL, b: Body, lang: Language) {
    return systemContext(this.db, u, action.slice("memory.".length), key, url, b, lang, this.client.env, policy(), work => {
      const changes = new Map<string, unknown>();
      work({
        put: (name: string, value: unknown) => { changes.set(name, value); },
        delete: (name: string) => changes.set(name, undefined) && true,
      });
      if (changes.size) this.engine.commit(changes);
    });
  }
  private async recovery(u: User, action: string, b: Body) {
    const { engine } = this;
    const result = (data: object) => json({ api_version: version, capabilities, ...engine.health(), ...data });
    if (action === "recovery.status") return result(await engine.status());
    if (action === "recovery.list") return result({ snapshots: engine.list() });
    if (action === "recovery.report") {
      const report = await engine.report();
      await this.incident(u, "invariant");
      return result(report);
    }
    // Every answer is explicit. A lost field must not turn a preview into a run or pick another snapshot.
    const facts = { action, b: pack(b) };
    if (action === "recovery.run")
      return result(await engine.run(ask("route.recovery", facts, object({ dry_run: bool })).dry_run));
    if (action === "recovery.snapshot")
      return result({ snapshot: await engine.snapshot(ask("route.recovery", facts, object({ label: str })).label) });
    if (action !== "recovery.rollback") throw missing();
    const { snapshot_id } = ask("route.recovery", facts, object({ snapshot_id: nullable(str) }));
    return result({ snapshot: await engine.rollback(snapshot_id ?? undefined) });
  }
  private language(asked: unknown, lang: Language, strict = false) {
    return ask("workspace.language", { asked, lang, strict }, oneOf("en", "es"));
  }
  /** Installation URLs from the environment, plus the saved email preference. */
  private preferences(ws: string) {
    const { CORE_URL: core, VIBE_URL: vibe } = this.client.env;
    const defaults = ask("workspace.defaults", {
      core, core_parsed: urlFacts(core), vibe, vibe_parsed: urlFacts(vibe),
    }, settingsShape);
    const saved = this.db.get<{ email_notifications?: boolean }>("settings:" + ws);
    return ask("feeds.prefs", {
      settings: pack({ ...defaults, email_notifications: saved?.email_notifications === true }),
    }, settingsShape);
  }
  private settings(u: User, lang: Language, b?: Body) {
    const { db } = this;
    let settings = this.preferences(u.workspace_id);
    if (b) {
      const saved = ask("workspace.settings", {
        b: pack(b), settings: pack(settings),
      }, object({
        settings: settingsShape, preferred: maybe(oneOf("en", "es")),
      }));
      ({ settings } = saved);
      if (saved.preferred) {
        lang = u.preferred_language = saved.preferred;
        db.put("user:" + u.email, u);
      }
      db.put("settings:" + u.workspace_id, { email_notifications: settings.email_notifications });
    }
    return json({
      settings: ask("workspace.settings_view", {
        settings: pack(settings), lang, preferred: u.preferred_language,
      }, object({
        core_url: str, vibe_url: str, email_notifications: bool,
        locale: oneOf("en", "es"), preferred_language: maybe(oneOf("en", "es")),
      })),
    });
  }
  /** The research runs of a workspace, newest first. */
  private runs(ws: string) {
    const all = this.list<ResearchRun>("run:");
    const mine = this.visible(all.map((r) => ({ owner: r.workspace_id })), ws);
    return this.ordered(all.filter((_, i) => mine[i]), run => run.created_at);
  }
  private runOf(o: Opportunity) {
    return o.run_id ? this.db.get<ResearchRun>("run:" + o.run_id) : undefined;
  }
  /** Who owns a project and how it is shared with this user. */
  private access(u: User, o?: Opportunity) {
    const role = o && o.workspace_id !== u.workspace_id
      ? this.db.get<ProjectShare>("share:" + o.id + ":" + u.email)?.role : undefined;
    return { owner: o?.workspace_id, role };
  }
  /** Ask the access rules in batches, so the size of a workspace never matters. */
  private visible(
    rows: { owner?: string; role?: string; score?: number; tags?: string[]; text?: string }[], workspace: string,
    filters: { query?: string; tag?: string; min?: number } = {},
  ) {
    const shown: boolean[] = [];
    for (let i = 0; i < rows.length;) {
      const batch: object[] = [];
      for (let size = 0; i < rows.length && batch.length < 500 && (!size || size < 100000); i++) {
        const { owner = "", role = "", score = 0, tags = [], text = "" } = rows[i];
        batch.push({ owner, role, score, tags, text });
        size += text.length + tags.join().length + 1;
      }
      shown.push(...ask("workspace.visible", {
        workspace, rows: batch, ...filters, filtered: "min" in filters,
      }, flags(batch.length)));
    }
    return shown;
  }
  /** Projects the user can read that match the filters, highest score first. */
  private search(u: User, params: URLSearchParams) {
    const query = params.get("q")?.toLowerCase() ?? "", tag = params.get("tag") ?? "";
    const all = this.list<Opportunity>("opp:");
    const shown = this.visible(all.map((o) => ({
      ...this.access(u, o), score: o.score.pulse_score, tags: tag ? o.tags : [],
      text: query && [o.title, o.problem, o.target_customer, ...o.tags].join(" ").toLowerCase(),
    })), u.workspace_id, { query, tag, min: Number(params.get("min_score")) });
    return this.ordered(all.filter((_, i) => shown[i]), (o) => o.score.pulse_score);
  }
  /** Items by score or time in the order of the rules. Ties keep their storage order. */
  private ordered<T>(items: T[], value: (item: T) => number) {
    const groups = new Map<number, T[]>();
    for (const item of items) {
      const group = groups.get(value(item));
      if (group) group.push(item);
      else groups.set(value(item), [item]);
    }
    return this.order([...groups.keys()]).flatMap((key) => groups.get(key)!);
  }
  /** One call takes at most 1,000 values, so merge longer lists from sorted halves. */
  private order(values: number[]): number[] {
    if (values.length <= 1000) {
      const found = ask("workspace.order", { values }, listOf(num)), known = new Set(values);
      if (found.length !== known.size || new Set(found).size !== known.size || found.some((n) => !known.has(n)))
        throw new RulesFailure();
      return found;
    }
    const half = values.length >> 1, merged: number[] = [];
    let a = this.order(values.slice(0, half)), b = this.order(values.slice(half));
    while (a.length && b.length) {
      // The first 500 of both halves always include the next 500 overall.
      const next = new Set(this.order([...a.slice(0, 500), ...b.slice(0, 500)]).slice(0, 500));
      merged.push(...next);
      a = a.filter((n) => !next.has(n));
      b = b.filter((n) => !next.has(n));
    }
    return [...merged, ...a, ...b];
  }
}

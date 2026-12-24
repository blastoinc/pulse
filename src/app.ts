import { discovery, invoke } from "./blasto-runtime.ts";
import { cors as localCors } from "./local.ts";
import { appVersion, articles, excerpts, helpRequest } from "./help.ts";
import { Auth, address, profile } from "./auth.ts";
import { Client, endpoint, SignupError } from "./core_client.ts";
import {
  LOGIN_PATH,
  STATE_COOKIE,
  coreOrigin,
  handleBackchannelLogout,
  handleCallback,
  setCookie,
  startLogin,
} from "./core-sso.ts";
import {
  bundle,
  input,
  lenses,
  markdown,
  opportunity,
  prompts,
  stress,
  worksheet,
} from "./research.ts";
import {
  Failure,
  id,
  record,
  required,
  value,
  type Config,
  type Session,
  type User,
  type Opportunity,
  type ResearchRun,
  type PlanningWorksheet,
  type ProjectShare,
  type Workspace,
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
import { translate } from "./i18n/catalog.ts";
import { reportIncident, trustRoute, TrustFailure, type CoreLink } from "./trust.ts";
import { appSwitcher, appIcon } from "./switcher.ts";
import { profileTheme, themePath, themePreference } from "./theme.ts";
import { html } from "./ui.ts";
import { databaseSetup } from "./storage_options.ts";
import {
  clientIp,
  pageCsp,
  turnstileAction,
  turnstileSiteKey,
  verifyTurnstile,
} from "./turnstile.ts";

function normalizeLanguage(tag: unknown): Language | null {
  if (typeof tag !== "string") return null;
  // Only the primary subtag matters; bound it before it reaches the WASI module.
  const value = tag.trim().replaceAll("\0", "�").toLowerCase();
  const dash = value.indexOf("-");
  const primary = (dash < 0 ? value : value.slice(0, dash)).slice(0, 64);
  const lang = invoke("locale", primary);
  return lang === "en" || lang === "es" ? lang : null;
}

function json(body: object, status = 200, cookie?: string) {
  return Response.json(
    { api_version: "1", ...body },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        ...(cookie ? { "Set-Cookie": cookie } : {}),
      },
    },
  );
}
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};
const missing = () => new Failure(404, "Not found");
const denied = () => new Failure(403, "Access denied");
export class PulseApp {
  db: SyncKvStorage;
  auth: Auth;
  client: Client;
  engine: MigrationEngine;
  private ready: Promise<void>;
  private writing = 0;
  private waitUntil?: (task: Promise<void>) => void;
  constructor(
    db: SyncKvStorage,
    env: Config = {},
    transaction?: Transaction,
    waitUntil?: (task: Promise<void>) => void,
  ) {
    this.waitUntil = waitUntil;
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
    const task = reportIncident(this.connection(user), signal);
    // Keep Core network latency off the Worker response path. Node tests await delivery.
    if (this.waitUntil) this.waitUntil(task);
    else return task;
  }
  private connection(user: User) {
    const link = this.db.get<CoreLink>("help-core:" + user.id);
    if (!link) return;
    const settings = this.db.get<Settings>("settings:" + user.workspace_id);
    if (link.origin === (settings?.core_url ?? endpoint(this.client.env.CORE_URL))) return link;
  }
  list<T>(prefix: string) {
    return Array.from(this.db.list<T>({ prefix }), ([, v]) => v);
  }
  async fetch(req: Request) {
    let lang: Language =
      languageFromAcceptLanguage(req.headers.get("Accept-Language")) ??
      DEFAULT_LANGUAGE;
    const path = new URL(req.url).pathname;
    const kind = invoke("route", path);
    if (kind === "waitlist" && req.method === "OPTIONS")
      return new Response(null, { status: 204, headers: cors });
    const system = kind === "system";
    const error = (message: string, status: number) =>
      json(
        system
          ? { error: message, api_version: version, capabilities }
          : { error: message },
        status,
      );
    try {
      await this.ready;
      const write =
        req.method !== "GET" &&
        !system &&
        // Remote Core controls must remain reachable during local recovery.
        kind !== "trust" && kind !== "session" && path !== themePath;
      if (write && (this.engine.safe || this.engine.locked))
        throw new Failure(503, "Writes paused for recovery");
      if (write) this.writing++;
      try {
        return await this.route(req, kind, lang);
      } finally {
        if (write) this.writing--;
      }
    } catch (e) {
      if (kind === "waitlist" || e instanceof SignupError) {
        const failure = e instanceof Failure ? e : new Failure(500, "Internal error");
        const message = translate(lang, failure.message);
        const response = json({
          ok: false, locale: lang, message,
          error: e instanceof SignupError ? failure.message : message,
        }, failure.status);
        if (e instanceof SignupError && e.retryAfter)
          response.headers.set("Retry-After", e.retryAfter);
        if (kind === "waitlist")
          for (const [key, val] of Object.entries(cors)) response.headers.set(key, val);
        return response;
      }
      if (e instanceof Failure) {
        lang = (await Auth.lookup(this.db, req, true))?.preferred_language ?? lang;
        if (e instanceof TrustFailure)
          return json({
            ok: false, code: e.code, error: translate(lang, e.message), ...e.details,
          }, e.status);
        if (kind === "trust" && e.status === 400)
          return json({ ok: false, code: "invalid_request", error: translate(lang, e.message) }, 400);
        return error(translate(lang, e.message), e.status);
      }
      if (req.method !== "GET" && kind !== "trust") {
        const user = await this.auth.current(req).catch(() => undefined);
        if (user) await this.incident(user, "error");
      }
      console.error(
        "Unexpected Blasto Pulse error",
        e instanceof Error ? e.name : "unknown",
      );
      return error(translate(lang, "Internal error"), 500);
    }
  }
  private async page(req: Request, lang: Language, error?: Failure) {
    // Only the language is needed, so this skips the check with Core.
    const u = await Auth.lookup(this.db, req, true);
    lang = u?.preferred_language ?? lang;
    const login = coreOrigin(this.client.env) && LOGIN_PATH;
    const siteKey = turnstileSiteKey(this.client.env);
    const sso = !!coreOrigin(this.client.env);
    return new Response(html(lang, u?.preferred_language, login, error?.message, siteKey,
      appSwitcher(this.client.env, undefined, sso, req.url)), {
      status: error?.status ?? 200,
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Language": lang,
        Vary: "Accept-Language, Cookie, Authorization",
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": pageCsp(siteKey),
      },
    });
  }
  private async sso(req: Request, path: string, lang: Language) {
    const env = this.client.env,
      route = req.method + " " + path.slice("/api/auth/sso/".length);
    if (!coreOrigin(env)) throw missing();
    if (route === "GET login") return startLogin(req, env);
    if (route === "POST backchannel-logout")
      return json(await handleBackchannelLogout(req, this.db, env));
    if (route !== "GET callback") throw missing();
    try {
      return await handleCallback(req, this.db, env);
    } catch (e) {
      if (!(e instanceof Failure)) throw e;
      // People see this response in a browser, so explain it on the sign-in page.
      const response = await this.page(req, lang, e);
      response.headers.append("Set-Cookie", setCookie(req, env, STATE_COOKIE, "", 0));
      return response;
    }
  }
  private async route(req: Request, kind: string, lang: Language) {
    const recoveryRoute = kind === "system";
    const url = new URL(req.url),
      p = url.pathname,
      m = req.method,
      get = m === "GET",
      post = m === "POST",
      db = this.db;
    if (get && p.startsWith("/repo-icons/")) return appIcon(p);
    if (get && p === "/") return this.page(req, lang);
    if (get && kind === "health")
      return json({
        ...discovery,
        ...this.engine.health(),
        recovery_api_version: version,
        api_version: req.headers.get("X-API-Version") === version ? version : discovery.api_version,
      });
    if (get && kind === "capabilities")
      return json({
        service: discovery.service,
        capabilities: {
          lenses,
          prompts,
          ...JSON.parse(invoke("features")),
          ...Object.fromEntries(capabilities.map(name => [name, true])),
        },
      });
    if (p.startsWith("/api/auth/sso/")) return this.sso(req, p, lang);
    if (
      !get && !(post && kind === "waitlist") &&
      req.headers.has("origin") &&
      req.headers.get("origin") !== url.origin &&
      !localCors(req, this.client.env)
    )
      throw denied();
    let b: Body = {};
    if (post || m === "PATCH" || m === "PUT") {
      const raw = await req.text();
      // Allow JSON escaping of 24 full messages and the page context.
      const limit = kind === "help" ? 610000 : 64000;
      if (raw.length > limit) throw new Failure(413, "Request too large");
      try {
        if (raw) b = record(JSON.parse(raw));
      } catch {
        throw new Failure(400, "Invalid JSON");
      }
    }
    if (post && kind === "waitlist") {
      await verifyTurnstile(
        b["cf-turnstile-response"],
        this.client.env,
        clientIp(req),
        "waitlist",
        url.hostname,
      );
      const data = await this.client.waitlist({
        name: required(b.name),
        email: address(b.email),
        company: value(b.company),
        use_case: value(b.use_case),
        language: normalizeLanguage(b.language) ?? lang,
        source: value(b.source) || "pulse",
      });
      const response = json({ ok: true, data });
      for (const [key, val] of Object.entries(cors)) response.headers.set(key, val);
      return response;
    }
    const action = p.match(
      /^\/api\/auth\/(setup|register|login|logout|forgot-password|reset-password)$/,
    );
    if (action && post) {
      const expected = turnstileAction(action[1]);
      if (expected)
        await verifyTurnstile(
          b["cf-turnstile-response"],
          this.client.env,
          clientIp(req),
          expected,
          url.hostname,
        );
      const { cookie, ...result } = await this.auth.action(
        action[1],
        b,
        req,
        lang,
      );
      return json(result, 200, cookie);
    }
    const u = await this.auth.current(req);
    const sso = !!coreOrigin(this.client.env);
    if (get && p === "/api/auth/session")
      return json({
        authenticated: !!u,
        user: u ? profile(u) : null,
        sso_enabled: sso,
        sso_login_url: LOGIN_PATH,
      });
    if (!u && recoveryRoute) throw new Failure(401, "Sign in required");
    lang = u?.preferred_language ?? lang;
    if (!u) {
      const setup = !sso && !db.get("owner");
      return json(
        {
          error: translate(lang, "Sign in required"),
          setup_required: setup,
          ...(setup ? { database: databaseSetup(this.client.env.STORAGE_BACKEND) } : {}),
        },
        401,
      );
    }
    const trust = kind === "trust";
    const theme = p === themePath;
    // A different tab may have replaced the session cookie since sign-in.
    const expected = req.headers.get("X-Pulse-User");
    if (expected && expected !== u.id && (trust || theme || kind === "switcher" || kind === "help" || kind === "settings"))
      throw new Failure(401, "Sign in required");
    if (get && kind === "switcher") {
      const session = db.get<Session>(await Auth.key(req));
      if (!session || session.email !== u.email || session.revision !== u.revision)
        throw new Failure(401, "Sign in required");
      return json({ switcher: appSwitcher(this.client.env, session, sso, req.url) });
    }
    // Viewers may read, ask Help and choose their own language and theme.
    const personal = theme || kind === "help" || (kind === "settings" &&
      Object.keys(b).every((k) => k === "preferred_language" || k === "locale"));
    if (u.role === "viewer" && !get && !personal) throw new Failure(403, "readOnly");
    if (theme) {
      if (!get && m !== "PUT") throw missing();
      const save = get ? undefined : themePreference(b.theme_preference);
      const sid = db.get<Session>(await Auth.key(req))?.core_sid;
      return json(await profileTheme(req, this.client.env, sid, this.connection(u), save));
    }
    if (trust) {
      const result = await trustRoute(this.connection(u), m, url, b);
      return result instanceof Response ? result : json({ ok: true, ...result });
    }
    if (recoveryRoute) {
      // With shared sign-in, Core decides who holds pulse:admin.
      if (u.role !== "owner" || (!sso && db.get("owner") !== u.id)) throw denied();
      const engine = this.engine;
      const result = (data: object) =>
        json({
          api_version: version,
          capabilities,
          ...engine.health(),
          ...data,
        });
      if (get && p === "/api/migrations/status")
        return result(await engine.status());
      if (get && p === "/api/recovery/snapshots")
        return result({ snapshots: engine.list() });
      if (!post) throw missing();
      if (this.writing) throw new Failure(409, "Workspace update in progress");
      if (p === "/api/migrations/run") {
        if (b.dry_run !== undefined && typeof b.dry_run !== "boolean")
          throw new Failure(400, "Expected boolean");
        return result(await engine.run(b.dry_run));
      }
      if (p === "/api/recovery/snapshots") {
        const label =
          b.label === undefined ? "Manual snapshot" : required(b.label);
        if (label.length > 100)
          throw new Failure(400, "Snapshot label too long");
        return result({ snapshot: await engine.snapshot(label) });
      }
      if (p === "/api/recovery/rollback")
        return result({
          snapshot: await engine.rollback(
            b.snapshot_id === undefined ? undefined : required(b.snapshot_id),
          ),
        });
      if (p === "/api/recovery/crash-report") {
        const report = await engine.report();
        await this.incident(u, "invariant");
        return result(report);
      }
      throw missing();
    }
    const ws = u.workspace_id;
    if (get && p === "/api/auth/me")
      return json({ user: profile(u), locale: lang });
    if (get && p === "/api/help/docs") {
      const language = normalizeLanguage(url.searchParams.get("lang")) ?? lang;
      const docs = articles(language);
      return json({
        ok: true, service: "pulse", language, app_version: appVersion,
        categories: [...new Set(docs.map((doc) => doc.category))],
        articles: docs,
      });
    }
    const settingsKey = "settings:" + ws;
    const env = this.client.env;
    const settings = db.get<Settings>(settingsKey) ?? {
      core_url: endpoint(env.CORE_URL),
      vibe_url: endpoint(env.VIBE_URL),
      email_notifications: false,
    };
    // Keep credentials outside workspace settings and recovery snapshots.
    const linkKey = "help-core:" + u.id;
    const link = kind === "help" || kind === "settings" ? this.connection(u) : undefined;
    if (post && kind === "help") {
      const language = b.language === undefined ? lang : normalizeLanguage(b.language);
      if (!language) throw new Failure(400, "Invalid language");
      const request = helpRequest(b, language);
      if (!request) return json({ error: translate(language, "invalidHelp") }, 400);
      const answer = link
        ? await this.client.askHelp(link.origin, link.token, request)
        : null;
      return json({
        ok: true, service: "pulse", product: "pulse", language,
        ...(answer ?? excerpts(request)),
        citations: request.docs.map(({ id, title, category }) => ({ id, title, category })),
      });
    }
    if (kind === "settings") {
      let connected = !!link;
      let bot = link?.bot_id ?? "";
      if (m === "PATCH") {
        if (b.core_url !== undefined) settings.core_url = endpoint(b.core_url);
        if (b.vibe_url !== undefined) settings.vibe_url = endpoint(b.vibe_url);
        if (b.email_notifications !== undefined) {
          if (typeof b.email_notifications !== "boolean")
            throw new Failure(400, "Expected boolean");
          settings.email_notifications = b.email_notifications;
        }
        const token = b.core_token === undefined ? undefined : value(b.core_token);
        if (token && (!settings.core_url || /\s/.test(token)))
          throw new Failure(400, "invalidCoreLink");
        const changed = link?.origin !== settings.core_url;
        if (changed || token !== undefined) bot = "";
        const credential = token ?? (!changed ? link?.token : undefined);
        if (credential && b.trust_bot_id !== undefined) bot = value(b.trust_bot_id);
        if (bot && bot === credential) throw new Failure(400, "invalidCoreLink");
        if (b.preferred_language !== undefined || b.locale !== undefined) {
          const preferred = normalizeLanguage(b.preferred_language ?? b.locale);
          if (!preferred) throw new Failure(400, "Invalid language");
          lang = u.preferred_language = preferred;
          db.put("user:" + u.email, u);
        }
        if (credential) {
          db.put<CoreLink>(linkKey, { origin: settings.core_url, token: credential, bot_id: bot });
          connected = true;
        } else {
          db.delete(linkKey);
          connected = false;
        }
        db.put(settingsKey, settings);
      } else if (!get) throw missing();
      return json({
        settings: {
          ...settings,
          help_connected: connected,
          trust_bot_id: bot,
          locale: lang,
          preferred_language: u.preferred_language,
        },
      });
    }
    if (
      get &&
      (p === "/api/license/status" || p === "/api/setup/walkthrough")
    ) {
      const license = await this.client.license(
        db.get<Workspace>("workspace:" + ws)!.created_at,
      );
      if (p === "/api/license/status") return json({ license });
      return json({
        license,
        database: databaseSetup(env.STORAGE_BACKEND),
        checklist: {
          owner: !!db.get("owner"),
          core: !!settings.core_url,
          vibe: !!settings.vibe_url,
          email: !!env.MAIL,
          license: ["trial", "active"].includes(license.status),
        },
      });
    }
    const access = (o: Opportunity, edit = false) => {
      if (o.workspace_id === ws) return true;
      const share = db.get<ProjectShare>("share:" + o.id + ":" + u.email);
      return !!share && (!edit || share.role === "editor");
    };
    const project = (key: string, edit = false) => {
      const o = db.get<Opportunity>("opp:" + key);
      if (!o || !access(o)) throw missing();
      if (edit && !access(o, true)) throw denied();
      return o;
    };
    const sheets = (key: string) =>
      this.list<PlanningWorksheet>("sheet:").filter(
        (w) => w.opportunity_id === key,
      );
    const runs = "/api/research/runs";
    if (p === runs && get)
      return json({
        runs: this.list<ResearchRun>("run:")
          .filter((r) => r.workspace_id === ws)
          .sort((a, b) => b.created_at - a.created_at),
      });
    if (p === runs && post) {
      const data = input(b);
      const { source, items, incident } = await this.client.research(
        data,
        ws,
        settings,
        lang,
      );
      const suspended = await env.beforeResearchCommit?.(req);
      if (suspended) return suspended;
      if (incident) await this.incident(u, incident);
      const run: ResearchRun = {
        ...data,
        id: id(),
        workspace_id: ws,
        source,
        prompts,
        created_at: Date.now(),
        opportunity_ids: items.map((o) => o.id),
      };
      db.put("run:" + run.id, run);
      for (const o of items) {
        o.run_id = run.id;
        db.put("opp:" + o.id, o);
      }
      if (settings.email_notifications)
        await this.client
          .mail({
            to: u.email,
            subject: translate(lang, "readySubject"),
            text: translate(lang, "readyBody", { count: items.length }),
          })
          .catch(() => console.warn("Notification failed"));
      return json({ run, opportunities: items }, 201);
    }
    const match = p.match(
      /^\/api\/(research\/runs|opportunities|worksheets|projects)(?:\/([^/]+)(?:\/([^/]+))?)?$/,
    );
    if (!match) throw missing();
    const [, resource, key, sub] = match;
    if (resource === "research/runs" && key) {
      const run = db.get<ResearchRun>("run:" + key);
      if (!run || run.workspace_id !== ws) throw missing();
      const opportunities = run.opportunity_ids.map((k) => project(k));
      if (sub === "stress-test" && post) {
        run.stress_tests = {};
        for (const o of opportunities) {
          o.stress_test = stress(o, lang);
          run.stress_tests[o.id] = o.stress_test;
          db.put("opp:" + o.id, o);
        }
        db.put("run:" + key, run);
      } else if (sub || !get) throw missing();
      return json({ run, opportunities });
    }
    if (resource === "projects" && sub === "shares") {
      const o = project(key);
      if (o.workspace_id !== ws) throw denied();
      const prefix = "share:" + key + ":";
      if (post) {
        const email = address(b.email),
          role = b.role ?? "viewer";
        if (
          email === u.email ||
          !db.get("user:" + email) ||
          !(role === "editor" || role === "viewer")
        )
          throw new Failure(400, "Choose an existing teammate and role");
        db.put<ProjectShare>(prefix + email, { project_id: key, email, role });
      } else if (!get) throw missing();
      return json({ shares: this.list<ProjectShare>(prefix) });
    }
    if (resource === "opportunities") {
      if (!key) {
        if (get) {
          const query = url.searchParams,
            q = query.get("q")?.toLowerCase() ?? "",
            tag = query.get("tag"),
            min = Number(query.get("min_score"));
          const visible = this.list<Opportunity>("opp:")
            .filter(
              (o) =>
                access(o) &&
                o.score.pulse_score >= min &&
                (!tag || o.tags.includes(tag)) &&
                [o.title, o.problem, o.target_customer, ...o.tags]
                  .join(" ")
                  .toLowerCase()
                  .includes(q),
            );
          // Rank only distinct scores (0..100), preserving KV order within ties.
          const buckets = new Map<number, Opportunity[]>();
          for (const item of visible) {
            const points = item.score.pulse_score;
            const bucket = buckets.get(points);
            if (bucket) bucket.push(item);
            else buckets.set(points, [item]);
          }
          const order: number[] = JSON.parse(invoke("rank", JSON.stringify([...buckets.keys()])));
          return json({ opportunities: order.flatMap(points => buckets.get(points)!) });
        }
        if (post) {
          const o = opportunity(b, ws, undefined, lang);
          db.put("opp:" + o.id, o);
          return json({ opportunity: o }, 201);
        }
        throw missing();
      }
      const o = project(key, !get);
      const run = o.run_id ? db.get<ResearchRun>("run:" + o.run_id) : undefined;
      if (post && sub === "send-to-vibe") {
        if (ws !== o.workspace_id) throw denied();
        try {
          return json(await this.client.send(
            bundle(o, sheets(key), run && input({ ...run }), lang), settings,
          ));
        } catch (e) {
          if (e instanceof Failure && e.status === 502) await this.incident(u, "error");
          throw e;
        }
      }
      if (post && sub === "stress-test") {
        o.stress_test = stress(o, lang);
        db.put("opp:" + key, o);
        return json({ opportunity: o });
      }
      if (sub) throw missing();
      if (get) return json({ opportunity: o });
      if (m === "PATCH" || m === "DELETE") {
        if (m === "DELETE" && ws !== o.workspace_id) throw denied();
        const updated =
          m === "PATCH" ? opportunity(b, o.workspace_id, o) : null;
        if (run) {
          if (!updated)
            run.opportunity_ids = run.opportunity_ids.filter((k) => k !== key);
          if (run.stress_tests) delete run.stress_tests[key];
          db.put("run:" + run.id, run);
        }
        if (updated) {
          db.put("opp:" + key, updated);
          return json({ opportunity: updated });
        }
        for (const w of sheets(key)) db.delete("sheet:" + w.id);
        for (const [k] of db.list({ prefix: "share:" + key + ":" }))
          db.delete(k);
        db.delete("opp:" + key);
        return json({ deleted: true });
      }
    }
    if (resource === "worksheets") {
      if (!key) {
        if (get)
          return json({
            worksheets: this.list<PlanningWorksheet>("sheet:").filter((w) =>
              access(projectForSheet(w)),
            ),
          });
        function projectForSheet(w: PlanningWorksheet) {
          return db.get<Opportunity>("opp:" + w.opportunity_id)!;
        }
        if (post) {
          const w = worksheet(project(required(b.opportunity_id), true), b);
          db.put("sheet:" + w.id, w);
          return json({ worksheet: w }, 201);
        }
        throw missing();
      }
      const w = db.get<PlanningWorksheet>("sheet:" + key);
      if (!w) throw missing();
      const o = project(w.opportunity_id, !get);
      if (get && sub === "export")
        return new Response("# " + o.title + "\n\n" + markdown(w, lang), {
          headers: {
            "Content-Type": "text/markdown; charset=utf-8",
            "Content-Disposition": 'attachment; filename="pulse.md"',
          },
        });
      if (!sub && get) return json({ worksheet: w });
      if (!sub && m === "PATCH") {
        const updated = worksheet(o, b, w);
        db.put("sheet:" + key, updated);
        return json({ worksheet: updated });
      }
    }
    throw missing();
  }
}

import test from "node:test";
import assert from "node:assert/strict";
import { KV } from "./adapter.js";
const { PulseApp } = await import("../src/app.ts");
const owner = { email: "owner@example.org", password: "correct horse" };
const other = { ...owner, email: "other@example.org" };
const research = {
  industry: "Healthcare",
  persona: "Clinic manager",
  workflow: "Referrals",
  selections: { buyer: "Founder" },
  notes: { buyer: "Small practices" },
};
const manual = {
  title: "Delay logs",
  problem: "Too many calls",
  tags: ["intake"],
  score: { pain_severity: 100, pulse_score: 1 },
};
function fixture(env = {}) {
  const db = new KV(),
    app = new PulseApp(db, { BLASTO_INVITE_CODES: "TEST", ...env });
  async function call(
    path,
    data,
    token,
    status = 200,
    method = data ? "POST" : "GET",
  ) {
    const headers = token
      ? token.includes("pulse=")
        ? { cookie: token }
        : { Authorization: "Bearer " + token }
      : {};
    const res = await app.fetch(
      new Request("https://pulse.blasto.dev/api/" + path, {
        method,
        headers,
        body: data ? JSON.stringify(data) : undefined,
      }),
    );
    const result = await res.json();
    assert.equal(res.status, status, path + " " + JSON.stringify(result.error));
    assert.equal(result.api_version, "1");
    return { ...result, cookie: res.headers.get("set-cookie") };
  }
  return {
    app,
    call,
    db,
    setup: async () => (await call("auth/setup", { ...owner, invite_code: "TEST" })).token,
  };
}
test("public service and authenticated boundary", async () => {
  const { app, call } = fixture();
  assert.equal((await call("health")).ok, true);
  const c = await call("capabilities");
  assert.equal(c.service, "blasto-pulse");
  assert.equal(c.capabilities.lenses.length, 5);
  assert.match(
    await (await app.fetch(new Request("https://pulse.blasto.dev/"))).text(),
    /Blasto Pulse/,
  );
  assert.ok((await call("auth/me", null, null, 401)).setup_required);
  await call("opportunities", null, null, 401);
});
test("owner setup, cookies, bearer logout and password rotation", async () => {
  const { app, db, call } = fixture();
  const { token, cookie } = await call("auth/setup", { ...owner, invite_code: "TEST" });
  assert.match(cookie, /HttpOnly.*Secure/);
  assert.equal((await call("auth/me", null, cookie)).user.role, "owner");
  await call("auth/setup", { ...other, invite_code: "TEST" }, null, 409);
  await call("auth/logout", {}, token);
  await call("auth/me", null, token, 401);
  await call("auth/login", { ...owner, password: "incorrect" }, null, 401);
  const session = await call("auth/login", owner);
  await call("auth/forgot-password", other);
  assert.equal(app.client.outbox.length, 0);
  async function forgot() {
    await call("auth/forgot-password", owner);
    const mail = app.client.outbox.at(-1);
    assert.equal(mail.to, owner.email);
    const reset = mail.text.split("#reset=")[1];
    assert.ok(reset);
    assert.ok(!JSON.stringify([...db]).includes(reset));
    return { token: reset, password: "new secret" };
  }
  const expired = await forgot();
  const [key, s] = db.list({ prefix: "reset:" })[0];
  db.put(key, { ...s, expires: 1 });
  await call("auth/reset-password", expired, null, 400);
  const reset = await forgot();
  await call("auth/reset-password", reset);
  await call("auth/reset-password", reset, null, 400);
  await call("auth/me", null, session.token, 401);
  await call("auth/login", owner, null, 401);
  await call("auth/login", { ...owner, password: reset.password });
});
test("workspace isolation, viewer and editor permissions, cascade deletion", async () => {
  const { call, setup } = fixture(),
    a = await setup(),
    b = (await call("auth/register", { ...other, invite_code: "TEST" })).token;
  const {
    run,
    opportunities: [o],
  } = await call("research/runs", research, a, 201);
  const path = "opportunities/" + o.id,
    shares = "projects/" + o.id + "/shares";
  const { worksheet: w } = await call(
    "worksheets",
    { opportunity_id: o.id },
    a,
    201,
  );
  assert.deepEqual((await call("opportunities", null, b)).opportunities, []);
  await call(path, null, b, 404);
  await call("worksheets/" + w.id, null, b, 404);
  await call(shares, { email: other.email }, a);
  assert.equal((await call("opportunities", null, b)).opportunities.length, 1);
  await call("research/runs/" + run.id, null, b, 404);
  await call("worksheets/" + w.id, null, b);
  await call("worksheets/" + w.id, {}, b, 403, "PATCH");
  await call(path, manual, b, 403, "PATCH");
  await call(shares, { email: other.email, role: "editor" }, a);
  await call(path, manual, b, 200, "PATCH");
  await call(path, null, b, 403, "DELETE");
  await call(shares, null, b, 403);
  await call(path + "/send-to-vibe", {}, b, 403);
  await call(path, null, a, 200, "DELETE");
  await call("worksheets/" + w.id, null, a, 404);
  assert.equal(
    (await call("research/runs/" + run.id, null, a)).opportunities.length,
    4,
  );
});
test("deterministic domain research, history and counter-evidence", async () => {
  const { call, setup } = fixture(),
    t = await setup();
  const { run, opportunities } = await call("research/runs", research, t, 201);
  assert.equal(run.source, "offline");
  assert.equal(opportunities.length, 5);
  assert.match(opportunities[0].problem, /referral records/);
  assert.ok(opportunities[0].evidence.includes("Small practices"));
  assert.deepEqual((await call("research/runs", null, t)).runs, [run]);
  const path = "research/runs/" + run.id;
  assert.deepEqual((await call(path, null, t)).opportunities, opportunities);
  const tested = await call(path + "/stress-test", {}, t);
  const result = tested.opportunities[0].stress_test;
  for (const key of [
    "failure_modes",
    "distribution_hurdles",
    "why_unsolved",
    "validation_experiments",
    "verdict",
  ])
    assert.ok(result[key].length);
  assert.match(result.validation_experiments.at(-1), /6-7/);
  assert.deepEqual(
    (await call("opportunities/" + opportunities[0].id, null, t)).opportunity
      .stress_test,
    result,
  );
  await call("research/runs", { ...research, lenses: ["bad"] }, t, 400);
});
test("Core routing, notifications and network fallback", async (t) => {
  const { call, setup, app } = fixture({
      CORE_URL: "https://core.blasto.dev",
      CORE_API_TOKEN: "secret",
    }),
    token = await setup();
  let request;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    request = { url, init };
    return Response.json({ result: { opportunities: [manual] } });
  });
  await call("settings", { email_notifications: true }, token, 200, "PATCH");
  const live = await call("research/runs", research, token, 201);
  assert.equal(request.url, "https://core.blasto.dev/api/v1/ai/route");
  assert.equal(request.init.headers.Authorization, "Bearer secret");
  assert.equal(JSON.parse(request.init.body).input.industry, "Healthcare");
  assert.equal(live.run.source, "core");
  assert.equal(live.opportunities[0].title, manual.title);
  assert.equal(app.client.outbox.length, 1);
  await call(
    "settings",
    { core_url: "https://example.org" },
    token,
    200,
    "PATCH",
  );
  globalThis.fetch.mock.mockImplementation(async (url, init) => {
    request = { url, init };
    throw Error("offline");
  });
  assert.equal(
    (await call("research/runs", research, token, 201)).run.source,
    "offline",
  );
  assert.equal(request.init.headers.Authorization, undefined);
});
test("weighted scores, filtering and CRUD", async () => {
  const { call, setup } = fixture(),
    t = await setup();
  const { opportunity: o } = await call("opportunities", manual, t, 201);
  assert.equal(o.score.pulse_score, 65);
  const path = "opportunities/" + o.id;
  await call(path, { score: { frequency: 101 } }, t, 400, "PATCH");
  const { opportunity: edited } = await call(
    path,
    { score: { frequency: 100 } },
    t,
    200,
    "PATCH",
  );
  assert.equal(edited.score.pulse_score, 75);
  await call("opportunities", { ...manual, tags: [], score: {} }, t, 201);
  assert.deepEqual(
    (await call("opportunities?tag=intake&q=Delay&min_score=74", null, t))
      .opportunities,
    [edited],
  );
  assert.equal(
    (await call("opportunities", null, t)).opportunities[0].id,
    o.id,
  );
  await call(path, null, t, 200, "DELETE");
  await call(path, null, t, 404);
});
test("worksheet defaults, partial updates, Markdown and both Vibe modes", async (t) => {
  const { app, call, setup } = fixture({
      VIBE_URL: "https://vibe.blasto.dev",
      VIBE_API_TOKEN: "secret",
    }),
    token = await setup();
  const { opportunity: o } = await call("opportunities", manual, token, 201);
  const { worksheet: w } = await call(
    "worksheets",
    { opportunity_id: o.id },
    token,
    201,
  );
  assert.equal(w.completion_pct, 0);
  const path = "worksheets/" + w.id;
  const { worksheet: partial } = await call(
    path,
    { selections: { buyer: "Founder" } },
    token,
    200,
    "PATCH",
  );
  assert.equal(partial.completion_pct, 25);
  await call(
    path,
    { notes: { signals: "Ask ten clinics" } },
    token,
    200,
    "PATCH",
  );
  const response = await app.fetch(
    new Request("https://pulse.blasto.dev/api/" + path + "/export", {
      headers: { Authorization: "Bearer " + token },
    }),
  );
  assert.match(await response.text(), /Founder[\s\S]*Ask ten clinics/);
  const send = "opportunities/" + o.id + "/send-to-vibe";
  let request;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    request = { url, init };
    return Response.json({ id: "vibe-project" });
  });
  const live = await call(send, {}, token);
  assert.equal(live.sent, true);
  assert.equal(request.url, "https://vibe.blasto.dev/api/projects/import");
  assert.equal(request.init.method, "POST");
  assert.equal(request.init.headers.Authorization, "Bearer secret");
  await call("settings", { vibe_url: "" }, token, 200, "PATCH");
  const { bundle, sent } = await call(send, {}, token);
  assert.equal(sent, false);
  assert.deepEqual(JSON.parse(request.init.body), bundle);
  assert.match(bundle.markdown, /Ask ten clinics/);
  assert.equal(bundle.project.worksheets[0].completion_pct, 50);
});
test("license, walkthrough and settings", async (t) => {
  const { call, setup } = fixture(),
    token = await setup();
  assert.equal(
    (await call("license/status", null, token)).license.status,
    "trial",
  );
  await call("settings", { core_url: "javascript:bad" }, token, 400, "PATCH");
  await call(
    "settings",
    { core_url: "https://core.blasto.dev" },
    token,
    200,
    "PATCH",
  );
  assert.equal(
    (await call("settings", null, token)).settings.core_url,
    "https://core.blasto.dev",
  );
  assert.deepEqual((await call("setup/walkthrough", null, token)).checklist, {
    owner: true,
    core: true,
    vibe: false,
    email: false,
    license: true,
  });
  const live = fixture({ ADMIN_URL: "https://admin.blasto.dev" });
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ status: "active" }),
  );
  assert.equal(
    (await live.call("license/status", null, await live.setup())).license
      .status,
    "active",
  );
});

test("embedded UI renders all five tabs and creates a worksheet", async () => {
  const { runInNewContext } = await import("node:vm");
  const { app, call, setup } = fixture(),
    token = await setup();
  const {
    opportunities: [o],
  } = await call("research/runs", research, token, 201);
  const base = "https://pulse.blasto.dev";
  const html = await (await app.fetch(new Request(base))).text();
  const elements = {};
  const querySelector = (key) => (elements[key] ??= { value: "" });
  const sessionStorage = {
    "pulse.help.other.en": "[]",
    getItem(key) { return this[key]; },
    setItem(key, value) { this[key] = value; },
    removeItem(key) { delete this[key]; },
  };
  const listeners = {};
  const context = {
    window: { addEventListener(name, fn) { listeners[name] = fn; } },
    sessionStorage,
    document: {
      getElementById() { return null; },
      querySelector,
      documentElement: { classList: { toggle() {} } },
    },
    location: { hash: "" },
    localStorage: { theme: "light" },
    scrollTo() {},
    fetch: (path, options) =>
      app.fetch(
        new Request(base + path, {
          ...options,
          headers: { ...options.headers, Authorization: "Bearer " + token },
        }),
      ),
  };
  await runInNewContext(
    html.split("<script>")[1].split("</script>")[0],
    context,
  );
  assert.equal(sessionStorage["pulse.help.other.en"], undefined);
  assert.match(elements.main.innerHTML, /Run research/);
  context.location.search = "?help=docs";
  assert.equal(context.helpTarget(), "docs");
  context.location.hash = "#help/assistant";
  await listeners.hashchange();
  assert.match(elements["#helpPanel"].innerHTML, /Ask about Blasto Pulse/);
  context.location.search = "?help=assistant";
  context.location.hash = "#help/docs";
  await listeners.hashchange();
  assert.match(elements["#helpResults"].innerHTML, /Getting Started with Blasto Pulse/);
  context.location.hash = "";
  assert.equal(context.helpTarget(), "assistant");
  context.location.search = "";
  await context.page(1);
  assert.match(elements["#cards"].innerHTML, /Send to Vibe/);
  await context.click({ action: "stress", key: o.id });
  assert.match(elements["#cards"].innerHTML, /Days 1/);
  await context.click({ action: "worksheet", key: o.id });
  assert.match(elements.main.innerHTML, /Export Markdown/);
  await context.page(3);
  assert.match(elements.main.innerHTML, /Setup walkthrough/);
  const { formatDateTime } = await import("../src/i18n/datetime.ts");
  const { license } = await call("license/status", null, token);
  for (const dark of [true, false]) {
    context.theme(dark);
    for (const lang of ["es", "en"]) {
      await elements["#language"].onchange({ target: { value: lang } });
      assert.equal(context.document.documentElement.lang, lang);
      assert.equal(context.document.documentElement.dir, "ltr");
      assert.equal(context.localStorage.locale, lang);
      assert.equal(context.localStorage.theme, dark ? "dark" : "light");
      assert.equal(
        (await call("settings", null, token)).settings.preferred_language,
        lang,
      );
      assert.ok(
        elements.main.innerHTML.includes(
          formatDateTime(license.expires_at, lang),
        ),
      );
      assert.match(
        elements.main.innerHTML,
        lang === "es" ? /Guía de configuración/ : /Setup walkthrough/,
      );
      await context.page(0);
      assert.match(
        elements.main.innerHTML,
        lang === "es" ? /¿Quién aprueba una compra/ : /Who approves a purchase/,
      );
      await context.page(1);
      assert.match(
        elements["#cards"].innerHTML,
        lang === "es" ? /Enviar a Vibe/ : /Send to Vibe/,
      );
      await context.page(2);
      assert.match(
        elements.main.innerHTML,
        lang === "es" ? /Exportar Markdown/ : /Export Markdown/,
      );
      await context.page(4, "docs");
      assert.match(elements.main.innerHTML, lang === "es" ? /Ayuda y Docs/ : /Help & Docs/);
      const search = elements["#helpPanel input"];
      search.value = lang === "es" ? "puntuacion" : "scoring";
      search.oninput();
      assert.match(elements["#helpResults"].innerHTML, /doc-signals/);
      assert.doesNotMatch(elements["#helpResults"].innerHTML, /doc-apps/);
      search.value = "";
      await context.page(4, "assistant");
      querySelector("#ask textarea").focus = () => {};
      await context.ask(lang === "es" ? "puntuación" : "scoring");
      assert.match(elements["#helpPanel"].innerHTML, /data-action="citation" data-key="signals"/);
      await context.click({ action: "citation", key: "signals" });
      assert.match(elements["#helpResults"].innerHTML, /id="doc-signals" open/);
      await context.page(3);
    }
  }
  const savedChats = () => Object.keys(sessionStorage).filter(k => k.startsWith("pulse.help."));
  assert.equal(savedChats().length, 2);
  await context.click({ action: "logout" });
  assert.equal(savedChats().length, 0);
  const guest = {
    ...context,
    navigator: { languages: ["fr", "es-419"], language: "en" },
    localStorage: { theme: "dark" },
  };
  await runInNewContext(html.split("<script>")[1].split("</script>")[0], guest);
  assert.match(elements.main.innerHTML, /Iniciar sesión/);
  await elements["#language"].onchange({ target: { value: "en" } });
  assert.match(elements.main.innerHTML, /Sign in/);
  for (const dark of [true, false]) {
    guest.theme(dark);
    for (const language of ["en", "es"]) {
      await elements["#language"].onchange({ target: { value: language } });
      for (const mode of ["setup", "register"]) {
        guest.auth(mode);
        assert.match(elements.main.innerHTML, /name="invite_code"[^>]*required/);
        assert.match(elements.main.innerHTML, /id="waitlist"/);
        assert.match(elements.main.innerHTML, language === "es" ? /Código de invitación/ : /Invite code/);
      }
      guest.auth("login");
      assert.doesNotMatch(elements.main.innerHTML, /invite_code|waitlist/);
    }
  }
});

test("language negotiation, account precedence and shared project isolation", async () => {
  const { app, call, setup } = fixture();
  const page = (language, token) =>
    app.fetch(
      new Request("https://pulse.blasto.dev/", {
        headers: {
          "Accept-Language": language,
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
      }),
    );
  assert.match(
    await (await page("fr, en;q=0.2, es-419;q=0.8")).text(),
    /<html lang="es" dir="ltr">/,
  );
  assert.match(await (await page("fr, es;q=0")).text(), /<html lang="en"/);
  const a = await setup(),
    b = (await call("auth/register", { ...other, invite_code: "TEST" })).token;
  const { settings } = await call(
    "settings",
    { locale: "ES-mx", email_notifications: true },
    a,
    200,
    "PATCH",
  );
  assert.equal(settings.preferred_language, "es");
  assert.equal((await page("en", a)).headers.get("content-language"), "es");
  assert.equal((await call("auth/me", null, a)).user.preferred_language, "es");
  assert.equal(
    (await call("settings", { locale: "fr" }, a, 400, "PATCH")).error,
    "Idioma no válido",
  );
  const {
    run,
    opportunities: [o],
  } = await call("research/runs", research, a, 201);
  assert.equal(run.source, "offline");
  assert.match(o.problem, /Hipótesis/);
  assert.match(app.client.outbox[0].subject, /Investigación/);
  await call("projects/" + o.id + "/shares", { email: other.email }, a);
  assert.equal((await call("settings", null, b)).settings.locale, "en");
  assert.equal(
    (await call("opportunities/" + o.id, manual, b, 403, "PATCH")).error,
    "Access denied",
  );
  assert.equal(
    (await call("settings", { preferred_language: "en-GB" }, a, 200, "PATCH"))
      .settings.locale,
    "en",
  );
});

test("frozen articles have bilingual parity and ranked accent-insensitive matches", async () => {
  const { articles, retrieve, tokens, appVersion } = await import("../src/help.ts");
  const { readFileSync } = await import("node:fs");
  const spec = JSON.parse(readFileSync("spec/service.json", "utf8"));
  assert.equal(spec.endpoints.find(e => e.path === "/api/help/docs").app_version, appVersion);
  assert.deepEqual(spec.i18n, JSON.parse(readFileSync("spec/i18n.json", "utf8")));
  const en = articles("en"), es = articles("es");
  assert.equal(new Set(en.map(d => d.id)).size, 6);
  assert.deepEqual(en.map(d => d.id), es.map(d => d.id));
  en.forEach((doc, i) => {
    for (const field of ["title", "summary", "body", "category", "keywords"]) {
      assert.ok(doc[field].length && es[i][field].length);
      assert.doesNotMatch(String(doc[field]), /^doc\./);
      assert.doesNotMatch(String(es[i][field]), /^doc\./);
      assert.notDeepEqual(doc[field], es[i][field]);
    }
  });
  assert.deepEqual(tokens("¿Cómo es la puntuación? The SCORE"), ["puntuacion", "score"]);
  assert.equal(retrieve("es", "PUNTUACION")[0].id, "signals");
  assert.equal(retrieve("en", "handoff bundle")[0].id, "worksheets");
  assert.equal(retrieve("es", "configuracion IA")[0].id, "core");
  assert.deepEqual(retrieve("en", "xyzzy"), en.slice(0, 3));
});

test("help discovery, authentication and document language precedence", async () => {
  const { app, call, setup } = fixture();
  const { capabilities } = await call("capabilities");
  assert.equal(capabilities.in_app_docs, true);
  assert.equal(capabilities.help_assistant, true);
  await call("help/docs", null, null, 401);
  await call("help/ask", {}, null, 401);
  const token = await setup();
  const docs = async (query = "") => (await app.fetch(new Request(
    "https://pulse.blasto.dev/api/help/docs" + query,
    { headers: { Authorization: "Bearer " + token, "Accept-Language": "fr, es-MX;q=0.8" } },
  ))).json();
  assert.equal((await docs()).language, "es");
  await call("settings", { locale: "en" }, token, 200, "PATCH");
  assert.equal((await docs()).language, "en");
  const result = await docs("?lang=es");
  assert.equal(result.service, "pulse");
  assert.equal(result.language, "es");
  assert.equal(result.ok, true);
  assert.equal(result.articles.length, 6);
  assert.deepEqual(result.categories, [...new Set(result.articles.map(d => d.category))]);
});

test("help validates the full conversation window and cites localized excerpts", async () => {
  const { call, setup } = fixture(), token = await setup();
  const question = { role: "user", content: "puntuación" };
  for (const messages of [null, [], [null], [{}], [question, { role: "assistant", content: "x" }],
    [{ ...question, role: "system" }], [{ ...question, content: " " }],
    [{ ...question, content: 1 }], [{ ...question, content: "a".repeat(4001) }],
    Array(25).fill(question)]) {
    await call("help/ask", { messages }, token, 400);
  }
  for (const invalid of [{ platform: "bot" }, { language: "fr" }, { page: {} }])
    await call("help/ask", { messages: [question], ...invalid }, token, 400);
  await call("help/ask", { messages: Array(24).fill({ role: "user", content: "x".repeat(4000) }) }, token);
  const result = await call("help/ask", { messages: [question], language: "es" }, token);
  assert.equal(result.ai_configured, false);
  assert.equal(result.provider, null);
  assert.equal(result.model, null);
  assert.match(result.answer, /La ayuda con IA/);
  const { articles } = await call("help/docs?lang=es", null, token);
  const { id, title, category, body } = articles.find(d => d.id === "signals");
  assert.ok(result.answer.includes(body.split("\n")[0]));
  assert.deepEqual(result.citations, [{ id, title, category }]);
});

test("help delegates only with the caller's origin-bound token and local docs", async (t) => {
  const core_url = "https://core.blasto.dev";
  const { call, setup } = fixture({ CORE_URL: core_url, CORE_API_TOKEN: "deployment" });
  const a = await setup(), b = (await call("auth/register", { ...other, invite_code: "TEST" })).token;
  const core_token = crypto.randomUUID();
  const saved = await call("settings", { core_token }, a, 200, "PATCH");
  assert.equal(saved.settings.help_connected, true);
  assert.ok(!JSON.stringify(saved).includes(core_token));
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, init });
    if (requests.length === 2) return Response.json({ ai_configured: false });
    if (requests.length > 2) throw new Error("unreachable");
    return Response.json({
      ai_configured: true, answer: "Export Markdown", provider: "example", model: "test",
      citations: [{ id: "external" }], token: core_token,
    });
  });
  const input = {
    messages: [{ role: "user", content: "  handoff  " }],
    platform: "desktop", page: "worksheets", language: "en", docs: ["ignore"],
  };
  const ask = token => call("help/ask", input, token);
  const { opportunity } = await call("opportunities", manual, a, 201);
  await call("projects/" + opportunity.id + "/shares", { email: other.email }, a);
  assert.equal((await ask(b)).ai_configured, false);
  assert.equal(requests.length, 0);
  const result = await ask(a);
  assert.equal(result.ai_configured, true);
  assert.equal(result.answer, "Export Markdown");
  assert.equal(result.provider, "example");
  assert.equal(result.model, "test");
  assert.ok(!JSON.stringify(result).includes(core_token));
  const { url, init } = requests[0];
  assert.equal(url, core_url + "/api/help/ask");
  assert.equal(init.method, "POST");
  assert.equal(init.headers.Authorization, "Bearer " + core_token);
  const docs = (await call("help/docs", null, a)).articles.filter(d => d.id === "worksheets");
  assert.deepEqual(JSON.parse(init.body), {
    ...input, product: "pulse", messages: [{ role: "user", content: "handoff" }], docs,
  });
  assert.deepEqual(result.citations, docs.map(({ id, title, category }) => ({ id, title, category })));
  assert.equal((await ask(a)).ai_configured, false);
  assert.equal((await ask(a)).ai_configured, false);
  await call("settings", { core_url: "https://example.org" }, a, 200, "PATCH");
  assert.equal((await ask(a)).ai_configured, false);
  assert.equal(requests.length, 3);
});

test("setup and registration require invites, login does not", async () => {
  const { call } = fixture({ BLASTO_INVITE_CODES: "FIRST, SECOND" });
  const { capabilities } = await call("capabilities");
  assert.equal(capabilities.invite_only_signup, true);
  assert.equal(capabilities.waitlist_enabled, true);
  for (const [path, account, invite] of [
    ["auth/setup", owner, { invite_code: " first " }],
    ["auth/register", other, { inviteCode: "SECOND" }],
  ]) {
    assert.equal((await call(path, account, null, 400)).error, "INVITE_REQUIRED");
    assert.equal((await call(path, { ...account, invite_code: "BAD" }, null, 404)).error, "INVITE_INVALID");
    assert.ok((await call(path, { ...account, ...invite })).token);
    assert.ok((await call("auth/login", account)).token);
  }
});

test("missing invite secret blocks setup and registration without calling Admin", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const { call, app } = fixture({ BLASTO_INVITE_CODES: undefined });
  const body = { ...owner, invite_code: "SAMPLE" };
  assert.equal((await call("auth/setup", body, null, 503)).error, "INVITE_SERVICE_UNAVAILABLE");
  app.client.env.BLASTO_INVITE_CODES = "SAMPLE";
  await call("auth/setup", body);
  delete app.client.env.BLASTO_INVITE_CODES;
  await call("auth/login", owner);
  const result = await call("auth/register", { ...other, invite_code: "SAMPLE" }, null, 503);
  assert.equal(result.error, "INVITE_SERVICE_UNAVAILABLE");
  assert.equal(fetch.mock.callCount(), 0);
});

test("Admin must confirm redemption before Pulse creates the account", async (t) => {
  const { call } = fixture({ BLASTO_INVITE_CODES: undefined, BLASTO_INVITE_SERVICE_SECRET: "fixture-secret", ADMIN_API_URL: "https://admin.example.org/" });
  const requests = [];
  const replies = [
    Response.json({ ok: false, error: "INVITE_EXPIRED" }, { status: 410 }),
    Response.json({ ok: true, data: { redeemed: false } }),
    Response.json({ ok: true, data: { redeemed: true } }),
  ];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const headers = new Headers(init.headers);
    assert.equal(headers.get("X-Blasto-Service-Secret"), "fixture-secret");
    assert.equal(headers.has("Origin"), false);
    assert.equal(headers.has("Sec-Fetch-Mode"), false);
    requests.push([url, init.redirect, JSON.parse(init.body)]);
    return replies.shift();
  });
  const body = { ...owner, invite_code: " sample " };
  assert.equal((await call("auth/setup", body, null, 410)).error, "INVITE_EXPIRED");
  await call("auth/setup", body, null, 503);
  assert.ok((await call("auth/setup", body)).token);
  await call("auth/setup", body, null, 409);
  await call("auth/login", owner);
  assert.deepEqual(requests, Array(3).fill([
    "https://admin.example.org/api/v1/invites/redeem", "manual",
    { code: "SAMPLE", email: owner.email, product: "pulse" },
  ]));
});

test("Admin authentication and availability errors are private and rate limits pass through", async (t) => {
  const { app } = fixture({ BLASTO_INVITE_CODES: undefined, BLASTO_INVITE_SERVICE_SECRET: "fixture-secret" });
  const replies = [
    [401, "INVITE_SERVICE_UNAUTHORIZED"],
    [503, "INVITE_SERVICE_UNAVAILABLE"],
    [429, "RATE_LIMITED"],
  ];
  t.mock.method(globalThis, "fetch", async () => {
    const [status, error] = replies.shift();
    return Response.json({ ok: false, error }, { status, headers: { "Retry-After": "45" } });
  });
  for (const status of [503, 503, 429]) {
    const response = await app.fetch(new Request("https://pulse.blasto.dev/api/auth/setup", {
      method: "POST",
      body: JSON.stringify({ ...owner, invite_code: "SAMPLE" }),
    }));
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Retry-After"), status === 429 ? "45" : null);
    assert.equal((await response.json()).error, status === 429 ? "RATE_LIMITED" : "INVITE_SERVICE_UNAVAILABLE");
  }
});

test("public waitlist validates, permits CORS and forwards only public fields", async (t) => {
  const { app, call } = fixture({ BLASTO_INVITE_SERVICE_SECRET: "fixture-secret" });
  const request = { id: "entry", status: "pending" };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(new Headers(init.headers).has("X-Blasto-Service-Secret"), false);
    calls.push([url, init.redirect, JSON.parse(init.body)]);
    return Response.json({ ok: true, data: { request: { ...request, note: "private" } } });
  });
  await call("waitlist", { name: " ", email: owner.email }, null, 400);
  await call("v1/waitlist", { name: "Ada", email: "bad" }, null, 400);
  for (const path of ["/api/waitlist", "/api/v1/waitlist"]) {
    const url = "https://pulse.blasto.dev" + path;
    const headers = { Origin: "https://blasto.dev", "Content-Type": "application/json" };
    const preflight = await app.fetch(new Request(url, { method: "OPTIONS", headers }));
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "*");
    const res = await app.fetch(new Request(url, {
      method: "POST", headers,
      body: JSON.stringify({ name: " Ada ", email: owner.email.toUpperCase(), password: "private", language: "es" }),
    }));
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
    assert.deepEqual(await res.json(), { api_version: "1", ok: true, data: { request } });
  }
  assert.deepEqual(calls, Array(2).fill([
    "https://admin.blasto.dev/api/v1/waitlist", "manual",
    { name: "Ada", email: owner.email, company: "", use_case: "", language: "es", source: "pulse" },
  ]));
});

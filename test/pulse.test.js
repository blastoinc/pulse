import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// Older developer installations can use the same TypeScript sources as Node 22.
if (!process.features.typescript) {
  const compiler = import.meta.resolve("typescript");
  const loader = `import ts from "${compiler}";
 import {readFile} from "node:fs/promises";
 export async function load(url,context,next){
 if(!url.endsWith(".ts"))return next(url,context)
 const source=await readFile(new URL(url),"utf8")
 return {format:"module",shortCircuit:true,source:ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText}
 }`;
  register("data:text/javascript," + encodeURIComponent(loader));
}
const { PulseApp } = await import("../src/app.ts");
class KV extends Map {
  get(k) {
    return structuredClone(super.get(k));
  }
  put(k, v) {
    this.set(k, structuredClone(v));
  }
  list({ prefix }) {
    return [...this]
      .filter(([k]) => k.startsWith(prefix))
      .map(([k]) => [k, this.get(k)]);
  }
}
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
    app = new PulseApp(db, env);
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
    setup: async () => (await call("auth/setup", owner)).token,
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
  const { token, cookie } = await call("auth/setup", owner);
  assert.match(cookie, /HttpOnly.*Secure/);
  assert.equal((await call("auth/me", null, cookie)).user.role, "owner");
  await call("auth/setup", other, null, 409);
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
    b = (await call("auth/register", other)).token;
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
  assert.match(result.validation_experiments.at(-1), /6–7/);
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

test("embedded UI renders all four tabs and creates a worksheet", async () => {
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
  const context = {
    document: {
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
  assert.match(elements.main.innerHTML, /Run research/);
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
      await context.page(3);
    }
  }
  await context.click({ action: "logout" });
  const guest = {
    ...context,
    navigator: { languages: ["fr", "es-419"], language: "en" },
    localStorage: { theme: "dark" },
  };
  await runInNewContext(html.split("<script>")[1].split("</script>")[0], guest);
  assert.match(elements.main.innerHTML, /Iniciar sesión/);
  await elements["#language"].onchange({ target: { value: "en" } });
  assert.match(elements.main.innerHTML, /Sign in/);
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
    b = (await call("auth/register", other)).token;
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

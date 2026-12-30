import test from "node:test";
import assert from "node:assert/strict";
import { KV, runPage } from "./adapter.js";
const { PulseApp } = await import("../src/app.ts");
const { pageFiles } = await import("../src/ui.ts");
const feedHost = (url) => {
  try {
    return ["hn.algolia.com", "www.reddit.com", "api.github.com", "itunes.apple.com", "api.stackexchange.com", "www.federalregister.gov"]
      .includes(new URL(String(url)).hostname);
  } catch {
    return false;
  }
};
const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (url, init) => {
  if (feedHost(url)) return new Response("{}", { status: 404 });
  return nativeFetch(url, init);
};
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
    app = new PulseApp(db, { BLASTO_SETUP_CODE: "TEST", BLASTO_INVITE_CODES: "TEST", ...env });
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
  const page = await (await app.fetch(new Request("https://pulse.blasto.dev/"))).text();
  assert.match(page, /Blasto Pulse/);
  const header = page.slice(page.indexOf("<header"), page.indexOf("</header>"));
  assert.match(header, /^<header class="blasto-topbar">/);
  // The Blasto UI order. The kit hides the menu button on desktop and the switcher on phones.
  const order = ['id="menu"', "data-blasto-app-switcher", 'class="blasto-topbar-brand"', 'id="pageTitle"', "blasto-topbar-spacer",
    'class="blasto-topbar-actions"', 'id="language"', 'id="theme"', 'class="blasto-topbar-account"', 'id="logout"'].map(part => header.indexOf(part));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), order.join());
  assert.match(header, /<span class="blasto-topbar-name">Blasto Pulse<\/span>/);
  assert.match(header, /aria-controls="navSheet"[^>]* aria-label="Menu"/);
  assert.match(header, /data-blasto-app-switcher data-label="switcher_aria_label" aria-label="Switch Blasto app"/);
  assert.match(header, /<button id="logout" type="button" data-action="logout" class="btn btn-secondary" hidden>Sign out<\/button>/);
  assert.match(page.slice(page.indexOf('id="navSheet"')), /<div data-blasto-app-list><\/div>\s*<div id="sheetPages"/);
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
  assert.match(opportunities[0].evidence[0], /referral records/);
  assert.equal(new Set(opportunities.map((o) => o.title)).size, 5);
  assert.deepEqual(opportunities.map((o) => o.kind), ["system", "system", "feature", "feature", "feature"]);
  for (const o of opportunities) {
    assert.ok(o.solution);
    assert.equal(o.mvp_scope.length, 3);
  }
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
  await call("research/runs", { ...research, lenses: ["bad"] }, t, 201);
});
test("starter ideas suit the theme and never repeat the submitted text", async () => {
  const { call, setup } = fixture(), token = await setup();
  const workflow = "Lot of papwer to keep track of when closing on a house";
  for (const [lang, name] of [["en", "Deal Folder"], ["es", "Carpeta del expediente"]]) {
    await call("settings", { locale: lang }, token, 200, "PATCH");
    const { opportunities } = await call("research/runs", { ...research, workflow }, token, 201);
    assert.equal(opportunities[0].title, name);
    for (const { title, solution, problem, mvp_scope } of opportunities)
      assert.doesNotMatch([title, solution, problem, ...mvp_scope].join(" "), /papwer|\{\{/);
  }
  await call("settings", { locale: "en" }, token, 200, "PATCH");
  const stock = await call("research/runs", { ...research, workflow: "Counting warehouse stock" }, token, 201);
  assert.equal(stock.opportunities[0].title, "Pocket Stockroom");
});
test("an idea keeps its kind and solution, and older or odd ones stay valid", async (t) => {
  const { call, setup } = fixture({ CORE_URL: "https://core.blasto.dev", CORE_API_TOKEN: "secret" }), token = await setup();
  t.mock.method(globalThis, "fetch", async (url) => feedHost(url) ? new Response("{}", { status: 404 })
    : Response.json({ opportunities: [
      { ...manual, kind: "system", solution: "Tracks every form" }, { ...manual, kind: "platform", solution: null }, manual,
    ] }));
  const { run, opportunities } = await call("research/runs", research, token, 201);
  assert.equal(run.source, "core");
  assert.deepEqual(opportunities.map((o) => [o.kind, o.solution]),
    [["system", "Tracks every form"], [undefined, undefined], [undefined, undefined]]);
  const path = "opportunities/" + opportunities[0].id;
  const { opportunity } = await call(path, { title: "Form tracker" }, token, 200, "PATCH");
  assert.deepEqual([opportunity.title, opportunity.kind, opportunity.solution], ["Form tracker", "system", "Tracks every form"]);
});
test("long workflow and notes persist from multi-line research fields", async () => {
  const { call, setup } = fixture(),
    token = await setup();
  const workflow =
    "Coordinating referrals across clinics\nwith after-hours handoff notes";
  const notes = {
    buyer: "Small practices need a written after-hours path\nbefore they will approve a purchase",
  };
  const { run } = await call(
    "research/runs",
    { ...research, workflow, notes },
    token,
    201,
  );
  assert.equal(run.workflow, workflow);
  assert.equal(run.notes.buyer, notes.buyer);
  const saved = await call("research/runs/" + run.id, null, token);
  assert.equal(saved.run.workflow, workflow);
  assert.equal(saved.run.notes.buyer, notes.buyer);
  const listed = (await call("research/runs", null, token)).runs[0];
  assert.equal(listed.workflow, workflow);
  const { worksheet } = await call(
    "worksheets",
    { opportunity_id: saved.opportunities[0].id },
    token,
    201,
  );
  const planNotes = {
    scope: "Keep the first release to referral intake\nand status updates",
  };
  await call(
    "worksheets/" + worksheet.id,
    { notes: planNotes },
    token,
    200,
    "PATCH",
  );
  assert.equal(
    (await call("worksheets/" + worksheet.id, null, token)).worksheet.notes.scope,
    planNotes.scope,
  );
});
test("Core routing, notifications and network fallback", async (t) => {
  const { call, setup, app } = fixture({
      CORE_URL: "https://core.blasto.dev",
      CORE_API_TOKEN: "secret",
    }),
    token = await setup();
  let request;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (feedHost(url)) return new Response("{}", { status: 404 });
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
  globalThis.fetch.mock.mockImplementation(async (url, init) => {
    if (feedHost(url)) return new Response("{}", { status: 404 });
    request = { url, init };
    throw Error("offline");
  });
  assert.equal(
    (await call("research/runs", research, token, 201)).run.source,
    "offline",
  );
  assert.equal(request.url, "https://core.blasto.dev/api/v1/ai/route");
});
test("configured origins with surrounding whitespace still receive their deployment token", async (t) => {
  const { call, setup } = fixture({
    CORE_URL: " https://core.blasto.dev/ ", CORE_API_TOKEN: "core-secret",
    VIBE_URL: "\thttps://vibe.blasto.dev/\n", VIBE_API_TOKEN: "vibe-secret",
  });
  const token = await setup();
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (feedHost(url)) return new Response("{}", { status: 404 });
    requests.push([url, init.headers.Authorization]);
    return Response.json({ opportunities: [manual] });
  });
  const { run, opportunities } = await call("research/runs", research, token, 201);
  assert.equal(run.source, "core");
  await call("opportunities/" + opportunities[0].id + "/send-to-vibe", {}, token);
  assert.deepEqual(requests, [
    ["https://core.blasto.dev/api/v1/ai/route", "Bearer core-secret"],
    ["https://vibe.blasto.dev/api/projects/import", "Bearer vibe-secret"],
  ]);
});
test("oversized bodies are refused before they are parsed", async (t) => {
  const { app, call, setup } = fixture();
  await setup();
  const errors = t.mock.method(console, "error", () => {});
  const nested = '{"email":' + "[".repeat(40001) + "0" + "]".repeat(40001) + "}";
  assert.equal(nested.length, 80013);
  const parse = t.mock.method(JSON, "parse");
  // The limit applies before the syntax check, so invalid JSON gets the same answer.
  for (const body of [nested, "[".repeat(80013)]) {
    const response = await app.fetch(new Request("https://pulse.blasto.dev/api/auth/login", { method: "POST", body }));
    assert.equal(response.status, 413);
    assert.equal((await response.json()).error, "Request too large");
    assert.ok(!parse.mock.calls.some(({ arguments: [text] }) => text === body));
  }
  assert.equal(errors.mock.callCount(), 0);
  await call("auth/login", owner);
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
  assert.equal((await call("settings", null, token)).settings.vibe_url, "https://vibe.blasto.dev");
  const again = await call(send, {}, token);
  assert.equal(again.sent, true);
  const offline = fixture();
  const offlineToken = await offline.setup();
  const { opportunity: local } = await offline.call("opportunities", manual, offlineToken, 201);
  const { worksheet: localSheet } = await offline.call("worksheets", { opportunity_id: local.id }, offlineToken, 201);
  await offline.call("worksheets/" + localSheet.id, { selections: { buyer: "Founder" } }, offlineToken, 200, "PATCH");
  await offline.call("worksheets/" + localSheet.id, { notes: { signals: "Ask ten clinics" } }, offlineToken, 200, "PATCH");
  const { bundle, sent } = await offline.call("opportunities/" + local.id + "/send-to-vibe", {}, offlineToken);
  assert.equal(sent, false);
  assert.match(bundle.markdown, /Ask ten clinics/);
  assert.equal(bundle.project.worksheets[0].completion_pct, 50);
});
test("handoff keeps the lenses and model recorded on a stored run", async () => {
  const { call, setup, db } = fixture();
  const token = await setup();
  const { run, opportunities: [o] } = await call("research/runs", research, token, 201);
  db.put("run:" + run.id, { ...db.get("run:" + run.id), model: "reasoning", lenses: ["pain_mining"] });
  const { bundle } = await call("opportunities/" + o.id + "/send-to-vibe", {}, token);
  assert.equal(bundle.project.research.model, "reasoning");
  assert.deepEqual(bundle.project.research.lenses, ["pain_mining"]);
});
/** A signed-in owner with one opportunity, and a Vibe that gives the current reply. */
async function vibe(t, env = {}) {
  const found = fixture({ VIBE_API_TOKEN: "vibe-secret", ...env });
  const token = await found.setup();
  const { opportunity } = await found.call("opportunities", manual, token, 201);
  const state = { ...found, token, requests: [], reply: () => Response.json({ ok: true }, { status: 201 }) };
  state.warnings = t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (url, init) => {
    // Building the headers fails for the same values that a real fetch refuses.
    state.requests.push({ url, init, headers: new Headers(init.headers) });
    return state.reply();
  });
  state.send = status => found.call("opportunities/" + opportunity.id + "/send-to-vibe", {}, token, status);
  return state;
}
const sender = ({ headers }) =>
  ["authorization", "x-blasto-user-id", "x-blasto-user-email", "x-blasto-user-name"].map(name => headers.get(name));
for (const origin of ["https://vibe.blasto.dev", "https://vibe.dev.blasto.dev"]) {
  test("Send to Vibe names the signed-in user to " + origin, async t => {
    for (const VIBE_URL of [origin, origin + "/"]) {
      const { db, token, call, requests, send } = await vibe(t, { VIBE_URL });
      const { user } = await call("auth/me", null, token);
      assert.equal((await send()).sent, true);
      assert.equal(requests[0].url, origin + "/api/projects/import");
      assert.equal(requests[0].init.redirect, "manual");
      assert.deepEqual(sender(requests[0]), ["Bearer vibe-secret", user.id, owner.email, null]);
      for (const [name, header] of [["Ana Diaz", "Ana Diaz"], ["Ana D\u00edaz \u540d", "Ana%20D%C3%ADaz%20%E5%90%8D"], [" ", null]]) {
        db.put("user:" + owner.email, { ...db.get("user:" + owner.email), name });
        await send();
        assert.deepEqual(sender(requests.at(-1)), ["Bearer vibe-secret", user.id, owner.email, header]);
      }
      t.mock.restoreAll();
    }
  });
}
test("a configured Vibe origin receives the deployment token and the user identity", async t => {
  for (const VIBE_URL of [
    "https://vibe.example.org",
    "https://vibe.blasto.dev.example.org",
    "http://localhost:4000",
    "https://core.blasto.dev",
  ]) {
    const { token, call, requests, send } = await vibe(t, { VIBE_URL });
    const { user } = await call("auth/me", null, token);
    assert.equal((await send()).sent, true);
    assert.equal(requests[0].url, VIBE_URL + "/api/projects/import");
    assert.deepEqual(sender(requests[0]), ["Bearer vibe-secret", user.id, owner.email, null], VIBE_URL);
    t.mock.restoreAll();
  }
  // Without the token, Vibe has no reason to trust an identity.
  const { requests, send } = await vibe(t, { VIBE_URL: "https://vibe.blasto.dev", VIBE_API_TOKEN: "" });
  await send();
  assert.deepEqual(sender(requests[0]), [null, null, null, null]);
});
test("Send to Vibe opens the returned page only on the Vibe that received the plan", async t => {
  const state = await vibe(t, { VIBE_URL: "https://vibe.blasto.dev/" });
  const page = "https://vibe.blasto.dev/vibe/?handoff=a-1";
  for (const [url, open] of [
    [page, page], [undefined, undefined], [7, undefined], ["/vibe/?handoff=a-1", undefined], ["javascript:alert(1)", undefined],
    ["https://vibe.dev.blasto.dev/vibe/", undefined], ["https://vibe.blasto.dev.evil.example/", undefined],
    ["https://vibe.blasto.dev@evil.example/", undefined], ["http://vibe.blasto.dev/vibe/", undefined],
  ]) {
    state.reply = () => Response.json({ ok: true, url }, { status: 201 });
    const answer = await state.send();
    assert.equal(answer.sent, true);
    assert.equal(answer.open, open, String(url));
  }
});
test("a failed Vibe import names the upstream status and a safe reason", async t => {
  const state = await vibe(t, { VIBE_URL: "https://vibe.blasto.dev" });
  const { warnings, send, call, token } = state;
  const json = (status, body) => () => Response.json(body, { status });
  const cases = [
    [json(401, { error: "Sign in required" }), "(HTTP 401: Sign in required)"],
    [json(400, { ok: false, message: "Missing user identity" }), "(HTTP 400: Missing user identity)"],
    [json(403, { error: { code: "READ_ONLY", message: "Read only" } }), "(HTTP 403: Read only)"],
    [() => new Response(null, { status: 405 }), "(HTTP 405)"],
    [() => new Response("<h1>Bad gateway</h1>", { status: 502 }), "(HTTP 502)"],
    [json(500, { error: 7, message: ["no"] }), "(HTTP 500)"],
    [json(500, null), "(HTTP 500)"],
    [() => new Response(null, { status: 302, headers: { Location: "https://example.org/login" } }), "(HTTP 302)"],
    [json(500, { error: "Rejected vibe-secret for you" }), "(HTTP 500)"],
    [json(500, { error: "one\r\n\u0007 two\u202e {{count}} rulesUnavailable" }), "(HTTP 500: one two {{count}} rulesUnavailable)"],
    [json(500, { error: "x".repeat(2000000) }), "(HTTP 500: " + "x".repeat(200) + "...)"],
  ];
  for (const [reply, reason] of cases) {
    state.reply = reply;
    assert.equal((await send(502)).error, "Blasto Vibe import failed " + reason);
    assert.deepEqual(warnings.mock.calls.at(-1).arguments, ["Blasto Vibe import failed " + reason]);
  }
  await call("settings", { locale: "es" }, token, 200, "PATCH");
  state.reply = cases[0][0];
  assert.equal((await send(502)).error, "Error al importar en Blasto Vibe (HTTP 401: Sign in required)");
});
test("a Vibe that cannot be reached is named in both languages", async t => {
  const state = await vibe(t, { VIBE_URL: "https://vibe.blasto.dev" });
  for (const failure of [new TypeError("fetch failed vibe-secret"), new DOMException("late", "TimeoutError")]) {
    state.reply = () => { throw failure; };
    assert.equal((await state.send(502)).error, "Blasto Vibe import failed: could not reach Blasto Vibe");
  }
  await state.call("settings", { locale: "es" }, state.token, 200, "PATCH");
  assert.equal((await state.send(502)).error, "Error al importar en Blasto Vibe: no se pudo conectar con Blasto Vibe");
});
test("license, walkthrough and settings", async () => {
  const { call, setup } = fixture({ CORE_URL: "https://core.blasto.dev" }),
    token = await setup();
  const status = await call("license/status", null, token);
  delete status.cookie;
  assert.deepEqual(status, {
    ok: true, api_version: "1", mode: "free", valid: true, status: "active", plan: "community",
    is_comped: false, is_trial: false, trial_days_remaining: null, expires_at: null,
    entitlements: { products: ["*"] }, grace_until: null,
    license: { source: "local", status: "active", expires_at: null },
  });
  await call("settings", { core_url: "javascript:bad" }, token, 200, "PATCH");
  assert.equal(
    (await call("settings", null, token)).settings.core_url,
    "https://core.blasto.dev",
  );
  assert.equal("external_sources" in (await call("settings", null, token)).settings, false);
  const walkthrough = await call("setup/walkthrough", null, token);
  assert.deepEqual(walkthrough.license, status.license);
  assert.deepEqual(walkthrough.checklist, {
    owner: true,
    core: true,
    vibe: false,
    email: false,
    license: true,
  });
});

test("embedded UI renders Discover and Opportunities and creates a worksheet", async () => {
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
  await runPage(html, context);
  assert.equal(sessionStorage["pulse.help.other.en"], undefined);
  assert.match(elements.main.innerHTML, /Run research/);
  assert.match(pageFiles["app.css"], /textarea \{[^}]*resize: vertical/);
  assert.match(
    elements.main.innerHTML,
    /<textarea name="workflow" rows="4" placeholder="Coordinating referrals" required>/,
  );
  assert.doesNotMatch(elements.main.innerHTML, /<input[^>]*name="workflow"/);
  assert.match(elements.main.innerHTML, /<input type="text" name="industry"/);
  assert.match(elements.main.innerHTML, /<input type="text" name="persona"/);
  assert.match(elements.main.innerHTML, /<textarea rows="2" name="note-buyer"/);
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
  elements.main.innerHTML += "UNSAVED-PLAN";
  await context.click({ action: "stress", key: o.id });
  assert.match(elements.main.innerHTML, /UNSAVED-PLAN/);
  assert.match(elements.main.innerHTML, /id="plan"/);
  assert.match(elements["#opportunity"].innerHTML, /Days 1/);
  await context.page(2);
  assert.match(elements.main.innerHTML, /The setup checklist is in Blasto Core/);
  for (const dark of [true, false]) {
    context.BlastoUI.setPreference(dark ? "dark" : "light");
    for (const lang of ["es", "en"]) {
      await elements["#language"].onchange({ target: { value: lang } });
      assert.equal(context.document.documentElement.lang, lang);
      assert.equal(context.document.documentElement.dir, "ltr");
      assert.equal(context.localStorage.locale, lang);
      assert.equal(context.localStorage["blasto.theme_preference"], dark ? "dark" : "light");
      assert.equal(elements["#logout"].hidden, false);
      assert.equal(elements["#logout"].textContent, lang === "es" ? "Cerrar sesión" : "Sign out");
      assert.equal(
        (await call("settings", null, token)).settings.preferred_language,
        lang,
      );
      assert.match(elements.main.innerHTML, /https:\/\/github\.com\/blastoinc\/bugs"/);
      assert.match(elements.main.innerHTML, /https:\/\/github\.com\/blastoinc\/pulse\/releases"/);
      assert.match(
        elements.main.innerHTML,
        lang === "es" ? /La lista de configuración está en Blasto Core/ : /The setup checklist is in Blasto Core/,
      );
      assert.match(
        elements.main.innerHTML,
        lang === "es" ? /Blasto Pulse es gratis/ : /Blasto Pulse is free/,
      );
      await context.page(0);
      assert.match(
        elements.main.innerHTML,
        lang === "es" ? /¿Quién aprueba una compra/ : /Who approves a purchase/,
      );
      assert.match(
        elements.main.innerHTML,
        lang === "es"
          ? /<textarea name="workflow" rows="4" placeholder="Coordinación de derivaciones" required>/
          : /<textarea name="workflow" rows="4" placeholder="Coordinating referrals" required>/,
      );
      assert.match(elements.main.innerHTML, /<textarea rows="2" name="note-buyer"/);
      await context.page(1);
      assert.match(
        elements["#cards"].innerHTML,
        lang === "es" ? /Enviar a Vibe/ : /Send to Vibe/,
      );
      await context.click({ action: "worksheet", key: o.id });
      assert.match(
        elements.main.innerHTML,
        lang === "es" ? /Exportar Markdown/ : /Export Markdown/,
      );
      assert.match(elements.main.innerHTML, /<textarea rows="2" name="note-scope"/);
      await context.page(3, "docs");
      assert.match(elements.main.innerHTML, lang === "es" ? /Ayuda y Docs/ : /Help & Docs/);
      const search = elements["#helpPanel input"];
      search.value = lang === "es" ? "puntuacion" : "scoring";
      search.oninput();
      assert.match(elements["#helpResults"].innerHTML, /doc-signals/);
      assert.doesNotMatch(elements["#helpResults"].innerHTML, /doc-apps/);
      search.value = "";
      await context.page(3, "assistant");
      assert.match(
        elements["#helpPanel"].innerHTML,
        /<textarea rows="3" name="question" maxlength="4000" required>/,
      );
      querySelector("#ask textarea").focus = () => {};
      await context.ask(lang === "es" ? "puntuación" : "scoring");
      assert.match(elements["#helpPanel"].innerHTML, /data-action="citation" data-key="signals"/);
      await context.click({ action: "citation", key: "signals" });
      assert.match(elements["#helpResults"].innerHTML, /id="doc-signals" open/);
      await context.page(2);
    }
  }
  const savedChats = () => Object.keys(sessionStorage).filter(k => k.startsWith("pulse.help."));
  assert.equal(savedChats().length, 2);
  await context.click({ action: "logout" });
  assert.equal(savedChats().length, 0);
  assert.equal(elements["#logout"].hidden, true);
  const guest = {
    ...context,
    navigator: { languages: ["fr", "es-419"], language: "en" },
    localStorage: { theme: "dark" },
  };
  await runPage(html, guest);
  assert.equal(elements["#logout"].hidden, true);
  assert.match(elements.main.innerHTML, /Iniciar sesión/);
  await elements["#language"].onchange({ target: { value: "en" } });
  assert.match(elements.main.innerHTML, /Sign in/);
  for (const dark of [true, false]) {
    guest.BlastoUI.setPreference(dark ? "dark" : "light");
    for (const language of ["en", "es"]) {
      await elements["#language"].onchange({ target: { value: language } });
      guest.auth("register");
      assert.match(elements.main.innerHTML, /name="invite_code"[^>]*required/);
      assert.match(elements.main.innerHTML, language === "es" ? /Código de invitación/ : /Invite code/);
      assert.doesNotMatch(elements.main.innerHTML, /setup_code|waitlist/);
      guest.auth("login");
      assert.match(elements.main.innerHTML, /data-key="register"/);
      assert.doesNotMatch(elements.main.innerHTML, /invite_code|setup_code|waitlist/);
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
    /<html lang="es" dir="ltr"[ >]/,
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
  assert.match(o.problem, /Las solicitudes llegan incompletas/);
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
  const spec = JSON.parse(readFileSync("spec/service.blastospec", "utf8"));
  const docs = spec.provides.find(p => p.id === "pulse.api.v1").endpoints.find(e => e.path === "/api/help/docs");
  assert.equal(docs.notes.match(/App version: (\S+)\.(?: |$)/)[1], appVersion);
  assert.match(spec.invariants.find(i => i.id === "language").rule, /^spec\/i18n\.blastospec /);
  assert.equal(JSON.parse(readFileSync("spec/i18n.blastospec", "utf8")).service, "blasto-pulse");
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

test("help ignores leftover personal Core records and uses local docs", async (t) => {
  const { call, setup, db } = fixture({ CORE_URL: "https://core.blasto.dev", CORE_API_TOKEN: "deployment" });
  const token = await setup();
  const user = db.list({ prefix: "user:" })[0][1];
  db.put("help-core:" + user.id, { origin: "https://core.blasto.dev", token: "leftover", bot_id: "bot/1" });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, init });
    return Response.json({ ai_configured: true, answer: "Export Markdown", provider: "example", model: "test" });
  });
  const result = await call("help/ask", {
    messages: [{ role: "user", content: "handoff" }],
    platform: "desktop", page: "worksheets", language: "en",
  }, token);
  assert.equal(result.ai_configured, false);
  assert.equal(requests.length, 0);
  assert.ok(!JSON.stringify(result).includes("leftover"));
});

const coreOrigin = "https://core.blasto.dev";
const ssoSecret = "fixture-client-secret";
const trustBlock = {
  api_version: "v1", base: "/api/trust", risk_tiers: true, approvals: true,
  hard_caps: true, audit: true, undo: true, scoped_leases: true,
  secret_redaction: true, kill_switch: true, dry_run: true, circuit_breakers: true,
};
const RSA = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const ssoKeys = await crypto.subtle.generateKey(
  { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["sign", "verify"]);
const ssoJwk = await crypto.subtle.exportKey("jwk", ssoKeys.publicKey);
async function connected(t) {
  const live = new Set();
  const account = {
    sub: "user-1", email: owner.email, core_role: "owner", app_role: "admin",
    permissions: ["pulse:read", "pulse:research", "pulse:manage", "pulse:admin"],
  };
  const calls = [];
  const core = {
    calls, block: trustBlock, version: "2026-12-22", reply: () => ({}),
    research: () => Response.json({ opportunities: [manual] }), account,
  };
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    if (feedHost(url)) return new Response("{}", { status: 404 });
    const parsed = new URL(String(url));
    if (parsed.pathname === "/.well-known/jwks.json")
      return Response.json({ keys: [{ kty: ssoJwk.kty, n: ssoJwk.n, e: ssoJwk.e, kid: "key", use: "sig", alg: "RS256" }] });
    if (parsed.pathname === "/token" || parsed.pathname === "/introspect" || parsed.pathname === "/revoke") {
      const data = Object.fromEntries(new URLSearchParams(await new Response(init.body).text()));
      if (parsed.pathname === "/revoke") {
        live.delete(data.token);
        return Response.json({ ok: true });
      }
      if (parsed.pathname === "/introspect") {
        const claims = data.token.includes(".")
          ? JSON.parse(Buffer.from(data.token.split(".")[1], "base64url")) : { sid: data.token };
        return Response.json(live.has(claims.sid)
          ? { active: true, ...account, sid: claims.sid, app: "pulse", exp: Math.floor(Date.now() / 1000) + 600 }
          : { active: false });
      }
      const sid = "sid-" + live.size + "-" + Date.now();
      if (data.username !== account.email || data.password !== owner.password)
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      live.add(sid);
      return Response.json({ sid, access_token: "unused" });
    }
    const path = String(url).slice(coreOrigin.length);
    calls.push({ url, path, ...init, body: init.body && JSON.parse(init.body) });
    if (path === "/api/capabilities") return Response.json({
      api_version: core.version, capabilities: { trust_guardrails: core.block },
    });
    if (path === "/api/v1/ai/route") return core.research();
    const result = core.reply(path.split("?")[0]);
    if (result instanceof Response) return result;
    return Response.json({ ok: true, api_version: "v1", ...result });
  });
  const f = fixture({
    CORE_URL: coreOrigin, CORE_API_TOKEN: "deployment",
    CORE_SSO_URL: coreOrigin, CORE_SSO_CLIENT_SECRET: ssoSecret,
  });
  const login = async (permissions = account.permissions) => {
    account.permissions = permissions;
    return (await f.call("auth/login", { email: owner.email, password: owner.password })).token;
  };
  const token = await login();
  const personal = f.db.list({ prefix: "session:" })[0][1].core_sid;
  return { ...f, token, personal, core, login };
}

test("trust discovery fails closed for old Core, partial flags and shared projects", async (t) => {
  const { app, call, token, core, personal, login } = await connected(t);
  await call("trust/audit", null, null, 401);
  const viewer = await login(["pulse:read"]);
  assert.deepEqual((await call("trust/capabilities", null, viewer)).trust_guardrails, trustBlock);
  await call("trust/kill-switch/pause", { scope: "user" }, viewer, 403);
  core.calls.length = 0;
  core.account.permissions = ["pulse:read", "pulse:research", "pulse:manage", "pulse:admin"];
  const stale = await app.fetch(new Request("https://pulse.blasto.dev/api/trust/audit", {
    headers: { Authorization: "Bearer " + token, "X-Pulse-User": "other" },
  }));
  assert.equal(stale.status, 401);
  assert.equal(core.calls.length, 0);
  for (const block of [undefined, { ...trustBlock, api_version: "v2" },
    { ...trustBlock, base: "https://example.org" }]) {
    core.block = block;
    assert.equal((await call("trust/capabilities", null, token)).trust_guardrails, null);
  }
  core.block = { api_version: "v1", base: "/api/trust", kill_switch: true, audit: "true" };
  core.version = "1";
  await call("trust/kill-switch", null, token, 503);
  core.version = "2026-12-22";
  await call("trust/audit", null, token, 503);
  assert.ok(core.calls.every(r => r.path === "/api/capabilities" && !r.headers.Authorization));
  await call("trust/kill-switch", null, token);
  const last = core.calls.at(-1);
  assert.equal(last.headers.Authorization, "Bearer " + personal);
  assert.equal(last.headers["X-Blasto-Surface"], "pulse");
  assert.equal(last.redirect, "error");
});

test("automatic signals count occurrences once and preserve offline provenance", async (t) => {
  const { app, call, token, core, db } = await connected(t);
  const run = async () => (await call("research/runs", research, token, 201)).run.source;
  assert.equal(await run(), "core");
  core.research = () => new Response(null, { status: 429 });
  assert.equal(await run(), "offline");
  core.research = () => new Response(null, { status: 502 });
  assert.equal(await run(), "offline");
  core.research = () => Response.json({ opportunities: [] });
  core.reply = () => { throw Error("unavailable"); };
  assert.equal(await run(), "offline");
  core.reply = () => ({ tripped: true });
  assert.equal((await app.fetch(new Request("https://pulse.blasto.dev/api/recovery/crash-report", { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: "{}" }))).status, 200);
  await call("health");
  await call("health");
  db.put("boot_pending", true);
  await new PulseApp(db, app.client.env).fetch(new Request("https://pulse.blasto.dev/api/health"));
  const signals = core.calls.filter(r => r.path === "/api/trust/breakers/signals");
  assert.deepEqual(signals, []);
});

test("Core stops, resets, pending decisions and undo are scoped and never replayed", async (t) => {
  const { call, token, core, personal } = await connected(t);
  const post = (path, body, status) => call("trust/" + path, body, token, status);
  for (const scope of ["bot", "user", "store", "org"]) {
    await post("kill-switch/pause", { scope, scope_id: "one", actor: "other", surface: "admin" });
    assert.deepEqual(core.calls.at(-1).body, {
      scope, surface: "pulse", ...(scope === "user" ? {} : { scope_id: "one" }),
    });
    await post("kill-switch/resume", { scope, scope_id: "one", reason: " " }, 400);
    await post("kill-switch/resume", { scope, scope_id: "one", reason: "resolved" });
  }
  await post("kill-switch/pause", { scope: "global" }, 400);
  await post("breakers/r%2F1/reset", {}, 400);
  await post("breakers/r%2F1/reset", { reason: "resolved" });
  assert.equal(core.calls.at(-1).path, "/api/trust/breakers/r%2F1/reset");
  await call("trust/approvals", null, token);
  assert.equal(core.calls.at(-1).path, "/api/trust/approvals?status=pending&risk_tier=high_risk");
  for (const path of ["approvals/a%2Fb/approve", "approvals/a/deny", "audit/id/undo"]) {
    await post(path, { actor: "ignored", undo: "ignored" });
    assert.deepEqual(core.calls.at(-1).body, { surface: "pulse" });
    assert.equal(core.calls.at(-1).path, "/api/trust/" + path);
  }
  await call("settings", { locale: "es" }, token, 200, "PATCH");
  core.reply = () => Response.json({
    ok: false, api_version: "v1", error: personal, code: "breaker_open",
  }, { status: 409 });
  const before = core.calls.length;
  const failure = await post("kill-switch/resume", { scope: "user", reason: "resolved" }, 409);
  assert.equal(failure.code, "breaker_open");
  assert.match(failure.error, /pausas abiertas/);
  assert.equal(core.calls.length, before + 2);
});

test("scoped previews verify the original task and discard credentials", async (t) => {
  const { core, call, token, personal, db } = await connected(t);
  const lease_token = crypto.randomUUID();
  const context = { bot_id: "a", task_id: "b", store_id: "c", org_id: "d" };
  const body = { ...context, lease_token, action: "email.send", payload: { subject: "hello" } };
  core.reply = path => path.endsWith("/verify")
    ? { valid: true, lease: { id: "one", lease_token } }
    : { decision: "approval_required", preview: { subject: "hello", token: personal, lease_token } };
  const result = await call("trust/dry-run", body, token);
  assert.deepEqual(result.preview, { subject: "hello" });
  const [verify, dry] = core.calls.slice(-2);
  assert.equal(verify.path, "/api/trust/leases/verify");
  assert.deepEqual(verify.body, { ...context, surface: "pulse", lease_token, scopes: ["email:send"] });
  assert.equal(dry.path, "/api/trust/dry-run");
  assert.deepEqual(dry.body, { ...body, surface: "pulse" });
  assert.ok(core.calls.every(r => !r.url.includes(lease_token)));
  assert.ok(!JSON.stringify([...db]).includes(lease_token));
  await call("trust/leases/verify", { ...body, scopes: ["email:*"] }, token, 400);
  core.reply = () => ({ valid: false });
  await call("trust/dry-run", body, token, 403);
  assert.equal(core.calls.at(-1).path, "/api/trust/leases/verify");
  core.reply = () => ({ preview: { note: personal } });
  await call("trust/dry-run", { action: "email.send" }, token, 502);
});

test("search filters survive both audit exports and CSV is private", async (t) => {
  const { core, call, app, token, personal } = await connected(t);
  const query = "?actor=a&q=two+words&limit=5";
  core.reply = () => ({ entries: [{ id: "1", inputs: { password: "hidden" } }] });
  const audit = await call("trust/audit" + query, null, token);
  assert.equal(core.calls.at(-1).path, "/api/trust/audit" + query);
  assert.deepEqual(audit.entries[0].inputs, {});
  const file = await call("trust/audit/export" + query + "&format=json", null, token);
  assert.deepEqual(audit.entries, file.entries);
  const csv = () => app.fetch(new Request(
    "https://pulse.blasto.dev/api/trust/audit/export" + query + "&format=csv",
    { headers: { Authorization: "Bearer " + token } },
  ));
  core.reply = () => new Response("id\n1", { headers: { "Content-Type": "text/csv" } });
  const response = await csv();
  assert.equal(core.calls.at(-1).path, "/api/trust/audit/export" + query + "&format=csv");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(await response.text(), "id\n1");
  core.reply = () => new Response(personal, { headers: { "Content-Type": "text/csv" } });
  assert.equal((await csv()).status, 502);
});

test("long alert lists keep the latest state of each ID across batches", async (t) => {
  const { call, token, core } = await connected(t);
  const breakers = async alerts => {
    core.reply = () => ({ rules: [], alerts });
    return (await call("trust/breakers", null, token)).alerts;
  };
  const alerts = Array.from({ length: 1002 }, (_, i) => ({ id: "alert-" + i, state: "open" }));
  alerts[1001] = { id: "alert-0", state: "resolved" };
  // The latest state takes the first place of its ID.
  assert.deepEqual(await breakers(alerts), [alerts[1001], ...alerts.slice(1, 1001)]);
  // Repeats of many IDs span several batches, and one ID alone exceeds a batch.
  const many = Array.from({ length: 4500 }, (_, i) => ({ id: i % 3 ? "same" : i % 1300, at: i }));
  const expected = new Map();
  for (const alert of many) expected.set(alert.id, alert);
  assert.deepEqual(await breakers(many), [...expected.values()]);
});

test("Health polls, deduplicates trips and gates controls in both languages and themes", async (t) => {
  const { app, token, core } = await connected(t);
  const base = "https://pulse.blasto.dev";
  const html = await (await app.fetch(new Request(base, {
    headers: { Authorization: "Bearer " + token },
  }))).text();
  const at = "2026-12-22T18:00:00Z";
  const alert = { id: "one", at, bot_id: "b", signal: "error", service: "pulse" };
  const row = { metric: "tokens", scope: "bot", period: "daily", date: "2026-12-22",
    used: 1000, limit: 1000, remaining: 0 };
  const entry = { at, actor: "me", action: "caps.update", risk_tier: "write_reversible",
    decision: "allow", undo: { type: "restore" } };
  core.reply = path => ({
    "/api/trust/kill-switch": { stops: [{ scope: "bot", scope_id: "b", at }] },
    "/api/trust/breakers": {
      alerts: [alert, alert], rules: [{ ...alert, open: true, threshold: 3, window_seconds: 60 }],
    },
    "/api/trust/usage": {
      headroom: [row], alerts: [75, 90].map(threshold => ({ ...row, threshold })), frozen: true,
    },
    "/api/trust/approvals": { approvals: [{
      id: "a", created_at: at, action: "email.send", risk_tier: "high_risk",
      status: "pending", preview: { title: "<script>" },
    }] },
    "/api/trust/audit": { entries: [
      { ...entry, id: "a" }, { ...entry, id: "b", undo: null },
      { ...entry, id: "c", risk_tier: "high_risk" },
    ] },
  })[path];
  const elements = {};
  const querySelector = key => (elements[key] ??= { value: "" });
  let poll;
  const context = {
    document: { querySelector, documentElement: { classList: { toggle() {} } } },
    location: { hash: "" }, localStorage: { theme: "light" }, scrollTo() {},
    setTimeout(fn, ms) { if (ms === 30000) poll = fn; return 1; },
    clearTimeout() { poll = null; },
    fetch: (path, opts) => app.fetch(new Request(base + path, {
      ...opts, headers: { ...opts.headers, Authorization: "Bearer " + token },
    })),
  };
  await runPage(html, context);
  await context.page(2);
  for (const dark of [true, false]) {
    context.BlastoUI.setPreference(dark ? "dark" : "light");
    for (const lang of ["es", "en"]) {
      await elements["#language"].onchange({ target: { value: lang } });
      assert.equal(context.localStorage["blasto.theme_preference"], dark ? "dark" : "light");
      assert.match(
        elements.main.innerHTML,
        lang === "es" ? /Las aprobaciones y la parada de emergencia están en Blasto Core/ : /Approvals and emergency stop are in Blasto Core/,
      );
      assert.match(elements.main.innerHTML, /https:\/\/core\.blasto\.dev/);
      assert.doesNotMatch(elements.main.innerHTML, /trust-(audit|stop|preview|approvals)|Dry run|Simulación|Lease token|Core bot ID/);
    }
  }
  await context.page(0);
  assert.equal(poll ?? null, null);
});

test("cap errors retain current windows and discard upstream messages", async (t) => {
  const { core, call, token, personal } = await connected(t);
  const alerts = [{ metric: "spend_usd", threshold: 90 }];
  core.reply = () => Response.json({
    ok: false, api_version: "v1", code: "cap_exceeded", error: personal,
    alerts, frozen: true, metric: "spend_usd", headroom: [], credentials: personal,
  }, { status: 429 });
  const result = await call("trust/dry-run", { action: "model.infer" }, token, 429);
  assert.equal(result.code, "cap_exceeded");
  assert.deepEqual(result.alerts, alerts);
  assert.equal(result.frozen, true);
  assert.ok(!JSON.stringify(result).includes(personal));
});

const accountRequest = (path, data, base = "https://pulse.blasto.dev") =>
  new Request(base + "/api/auth/" + path, { method: "POST", body: JSON.stringify(data) });

test("setup needs the operator's code outside local mode", async () => {
  for (const env of [{ BLASTO_SETUP_CODE: undefined }, { BLASTO_SETUP_CODE: "  " }]) {
    const { app, call, db } = fixture(env);
    assert.equal((await call("capabilities")).capabilities.setup_code_required, true);
    const response = await app.fetch(accountRequest("setup", { ...owner, setup_code: "TEST" }));
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.error, "SETUP_CODE_NOT_CONFIGURED");
    assert.match(body.message, /BLASTO_SETUP_CODE/);
    assert.equal(db.get("owner"), undefined);
  }
  const { call, db } = fixture({ BLASTO_SETUP_CODE: " Open sesame " });
  assert.equal((await call("auth/setup", owner, null, 403)).error, "SETUP_CODE_INVALID");
  for (const setup_code of ["BAD", "open sesame", "Open", "Open sesame!", 7, ["Open sesame"], {}])
    assert.equal((await call("auth/setup", { ...owner, setup_code }, null, 403)).error, "SETUP_CODE_INVALID", String(setup_code));
  assert.equal(db.get("owner"), undefined);
  const { token } = await call("auth/setup", { ...owner, setup_code: "Open sesame" });
  assert.ok(token);
  assert.equal((await call("capabilities")).capabilities.setup_code_required, false);
  await call("auth/setup", { ...other, setup_code: "Open sesame" }, null, 409);
  assert.ok((await call("auth/login", owner)).token);
});

test("older and newer apps can send the setup code under each of its names", async () => {
  for (const code of [{ setup_code: "TEST" }, { invite_code: "TEST" }, { inviteCode: "TEST" },
    { setup_code: "TEST", invite_code: "TEST" }, { setup_code: "", invite_code: "TEST" }]) {
    const { call } = fixture();
    assert.ok((await call("auth/setup", { ...owner, ...code })).token, JSON.stringify(code));
  }
  // The new name wins when both are filled in.
  const { call } = fixture();
  const refused = await call("auth/setup", { ...owner, setup_code: "BAD", invite_code: "TEST" }, null, 403);
  assert.equal(refused.error, "SETUP_CODE_INVALID");
});

test("setup needs no code only for local mode on this computer", async () => {
  const setup = async (base, env) => {
    const { app } = fixture({ BLASTO_SETUP_CODE: undefined, ...env });
    const { capabilities } = await (await app.fetch(new Request(base + "/api/capabilities"))).json();
    const { status } = await app.fetch(accountRequest("setup", owner, base));
    return [capabilities.setup_code_required, status];
  };
  for (const base of ["http://localhost:8787", "http://127.0.0.1", "http://[::1]:8787"]) {
    assert.deepEqual(await setup(base, { BLASTO_LOCAL_MODE: "true" }), [false, 200], base);
    // The Host header alone proves nothing, so the operator has to turn local mode on.
    assert.deepEqual(await setup(base, {}), [true, 503], base);
  }
  assert.deepEqual(await setup("https://pulse.example.org", { BLASTO_LOCAL_MODE: "true" }), [true, 503]);
});

test("registration is closed unless the operator lists invite codes", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  for (const BLASTO_INVITE_CODES of [undefined, "", " , "]) {
    const { app, call, db, setup } = fixture({ BLASTO_INVITE_CODES });
    const { capabilities } = await call("capabilities");
    assert.equal(capabilities.invite_codes, false);
    assert.equal(capabilities.invite_only_signup, false);
    assert.equal(capabilities.waitlist, false);
    assert.equal(capabilities.waitlist_enabled, false);
    await setup();
    for (const body of [other, { ...other, invite_code: "TEST" }, { ...owner, invite_code: "" }]) {
      const response = await app.fetch(accountRequest("register", body));
      assert.equal(response.status, 403);
      assert.equal((await response.json()).error, "REGISTRATION_CLOSED");
    }
    assert.equal(db.get("user:" + other.email), undefined);
    assert.ok((await call("auth/login", owner)).token);
  }
  const { call, setup } = fixture({ BLASTO_INVITE_CODES: "FIRST, second" });
  assert.equal((await call("capabilities")).capabilities.invite_codes, true);
  await call("auth/register", { ...other, invite_code: "FIRST" }, null, 409);
  await setup();
  assert.equal((await call("auth/register", other, null, 400)).error, "INVITE_REQUIRED");
  assert.equal((await call("auth/register", { ...other, invite_code: "FIRST, second" }, null, 404)).error, "INVITE_INVALID");
  assert.ok((await call("auth/register", { ...other, invite_code: " first " })).token);
  assert.ok((await call("auth/register", { ...other, email: "third@example.org", inviteCode: "SECOND" })).token);
  await call("auth/register", { ...other, invite_code: "FIRST" }, null, 409);
  assert.equal(warn.mock.callCount(), 0);
});

test("the sign-in card shows only the codes and links that apply", async () => {
  const open = async (app, base = "https://pulse.blasto.dev") => {
    const elements = {};
    const context = {
      document: { querySelector: (key) => (elements[key] ??= { value: "" }), documentElement: { classList: { toggle() {} } } },
      location: { hash: "" }, localStorage: {}, scrollTo() {},
      fetch: (path, options) => app.fetch(new Request(base + path, options)),
    };
    await runPage(await (await app.fetch(new Request(base))).text(), context);
    return { context, elements };
  };
  for (const [env, offered] of [[{}, true], [{ BLASTO_INVITE_CODES: undefined }, false]]) {
    const { app, setup } = fixture(env);
    const { elements: first } = await open(app);
    assert.match(first.main.innerHTML, /data-mode="setup"/);
    assert.match(first.main.innerHTML, /name="setup_code"[^>]*required/);
    assert.doesNotMatch(first.main.innerHTML, /invite_code|waitlist/);
    await first["#language"].onchange({ target: { value: "es" } });
    assert.match(first.main.innerHTML, /Código de configuración/);
    await setup();
    const { context, elements } = await open(app);
    assert.match(elements.main.innerHTML, /data-mode="login"/);
    assert.equal(/data-key="register"/.test(elements.main.innerHTML), offered);
    context.auth("register");
    assert.equal(/data-mode="register"/.test(elements.main.innerHTML), offered);
  }
  // Local mode on this computer needs no code, so the card asks for none.
  const { app } = fixture({ BLASTO_LOCAL_MODE: "true", BLASTO_SETUP_CODE: undefined });
  const { elements } = await open(app, "http://localhost");
  assert.match(elements.main.innerHTML, /data-mode="setup"/);
  assert.doesNotMatch(elements.main.innerHTML, /setup_code|invite_code/);
});

test("wrong codes run out for a minute and are never stored", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { app, call, db } = fixture();
  await call("health");
  const before = db.size;
  for (let i = 0; i < 10; i++) await call("auth/setup", { ...owner, setup_code: "guess" + i }, null, 403);
  now += 15000;
  const blocked = await app.fetch(accountRequest("setup", { ...owner, setup_code: "TEST" }));
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("Retry-After"), "45");
  assert.equal((await blocked.json()).error, "RATE_LIMITED");
  assert.equal(db.size, before);
  now += 45000;
  await call("auth/setup", { ...owner, setup_code: "TEST" });
  // Each form counts on its own, and right codes do not count.
  for (let i = 0; i < 12; i++) await call("auth/register", { ...other, email: `user${i}@example.org`, invite_code: "TEST" });
  for (let i = 0; i < 10; i++) await call("auth/register", { ...other, invite_code: "guess" }, null, 404);
  await call("auth/register", { ...other, invite_code: "TEST" }, null, 429);
});

test("two people with the code cannot both become the owner", async () => {
  const { app, db } = fixture();
  const answers = await Promise.all([owner, other].map(account =>
    app.fetch(accountRequest("setup", { ...account, setup_code: "TEST" }))));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
  assert.equal(db.list({ prefix: "user:" }).length, 1);
});

test("old license, Admin and invite service settings change nothing and send nothing", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
  const { app, call, setup } = fixture({
    BLASTO_LICENSE_KEY: "old", LICENSE_TENANT_ID: "old", LICENSE_ED25519_PUBLIC_KEY: "old", LICENSE_OFFLINE_GRACE_HOURS: "x",
    BLASTO_ADMIN_URL: "https://admin.example.org", ADMIN_API_URL: "https://admin.example.org", ADMIN_URL: "nonsense",
    ADMIN_API_TOKEN: "old", ADMIN_PUBLIC_URL: "https://admin.example.org", BLASTO_INVITE_SERVICE_SECRET: "old",
    ADMIN: { fetch: () => assert.fail("Admin was called") },
  });
  const token = await setup();
  await call("auth/register", { ...other, invite_code: "TEST" });
  assert.equal((await call("license/status", null, token)).plan, "community");
  await call("setup/walkthrough", null, token);
  assert.ok(!(await call("app-switcher", null, token)).switcher.entitled_apps.some(({ id }) => id === "admin"));
  await call("waitlist", { name: "Ada", email: owner.email }, null, 410);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal((await app.fetch(new Request("https://pulse.blasto.dev/repo-icons/admin.svg"))).status, 404);
});

test("the waitlist is closed, reads nothing and keeps CORS", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
  const { app, call, db } = fixture({ TURNSTILE_REQUIRED: "true" });
  await call("health");
  db.put("waitlist:old", { email: "ada@example.org" });
  const before = structuredClone([...db]);
  for (const path of ["/api/waitlist", "/api/v1/waitlist"]) {
    const url = "https://pulse.blasto.dev" + path;
    const headers = { Origin: "https://blasto.dev", "Content-Type": "application/json" };
    const preflight = await app.fetch(new Request(url, { method: "OPTIONS", headers }));
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "*");
    for (const [language, message] of [["en", /Blasto is free/], ["es", /Blasto es gratis/]]) {
      const request = new Request(url, { method: "POST", headers: { ...headers, "Accept-Language": language }, body: "not JSON" });
      const res = await app.fetch(request);
      assert.equal(request.bodyUsed, false);
      assert.equal(res.status, 410);
      assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
      const body = await res.json();
      assert.equal(body.error, "WAITLIST_CLOSED");
      assert.match(body.message, message);
    }
  }
  assert.deepEqual([...db], before);
  assert.equal(fetch.mock.callCount(), 0);
});

test("links in mail use PULSE_URL and never trust the Host header", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  const logged = t.mock.method(console, "error", () => {});
  const sent = [];
  const MAIL = async (message) => { sent.push(message); };
  const forgot = async (base, env) => {
    const { app } = fixture({ MAIL, ...env });
    await app.fetch(accountRequest("setup", { ...owner, setup_code: "TEST" }, base));
    const response = await app.fetch(accountRequest("forgot-password", { email: owner.email }, base));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
    return sent.splice(0);
  };
  for (const [base, env, origin] of [
    ["https://evil.example", { PULSE_URL: "https://pulse.example.org" }, "https://pulse.example.org"],
    ["https://pulse.blasto.dev", {}, "https://pulse.blasto.dev"],
    ["http://localhost:8787", { BLASTO_LOCAL_MODE: "true" }, "http://localhost:8787"],
  ]) {
    const [mail] = await forgot(base, env);
    assert.ok(JSON.stringify(mail).includes(origin + "/#reset="), base);
  }
  assert.equal(logged.mock.callCount(), 0);
  assert.deepEqual(await forgot("https://pulse.example.org", {}), []);
  assert.match(String(logged.mock.calls[0].arguments[0]), /PULSE_URL/);
});

const turnstileKeys = {
  TURNSTILE_SITE_KEY: "site-key",
  TURNSTILE_SECRET_KEY: "secret-key",
};
const siteverify = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

function mockTurnstile(t, result) {
  const state = {
    success: true,
    hostname: "pulse.blasto.dev",
    ...result,
  };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const href = String(url);
    if (href === siteverify) {
      const body = Object.fromEntries(new URLSearchParams(init.body));
      assert.equal(body.secret, "secret-key");
      return Response.json(state);
    }
    throw new Error("unexpected fetch " + href);
  });
  return state;
}

test("Turnstile stays off when keys are unset", async () => {
  const { app, call } = fixture();
  const page = await app.fetch(new Request("https://pulse.blasto.dev/"));
  const html = await page.text();
  assert.equal(
    page.headers.get("Content-Security-Policy"),
    "default-src 'self'; img-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  assert.match(html, /const turnstileSiteKey = ""/);
  assert.doesNotMatch(html, /site-key|secret-key/);
  await call("auth/setup", { ...owner, invite_code: "TEST" });
  await call("auth/login", owner);
  await call("auth/forgot-password", owner);
});

test("Turnstile widget and CSP appear when a site key is configured", async () => {
  const { app } = fixture(turnstileKeys);
  const page = await app.fetch(new Request("https://pulse.blasto.dev/"));
  const html = await page.text();
  const csp = page.headers.get("Content-Security-Policy");
  assert.match(html, /const turnstileSiteKey = "site-key"/);
  assert.match(pageFiles["app.js"], /https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
  assert.match(pageFiles["app.js"], /cf-turnstile/);
  assert.match(pageFiles["app.js"], /data-action/);
  assert.doesNotMatch(pageFiles["app.js"], /site-key/);
  assert.match(csp, /script-src 'self' 'unsafe-inline' https:\/\/challenges\.cloudflare\.com/);
  assert.match(csp, /frame-src https:\/\/challenges\.cloudflare\.com/);
  assert.match(csp, /connect-src 'self' https:\/\/challenges\.cloudflare\.com/);
  assert.doesNotMatch(html, /secret-key/);
});

test("Turnstile accepts a valid token and rejects missing or invalid tokens", async (t) => {
  const result = mockTurnstile(t, { action: "setup" });
  const { app, call } = fixture(turnstileKeys);
  await call("auth/setup", { ...owner, invite_code: "TEST" }, null, 400);
  result.success = false;
  await call("auth/setup", {
    ...owner, invite_code: "TEST", "cf-turnstile-response": "bad",
  }, null, 403);
  result.success = true;
  const { token } = await call("auth/setup", {
    ...owner, invite_code: "TEST", "cf-turnstile-response": "ok",
  });
  result.action = "register";
  await call("auth/register", { ...other, invite_code: "TEST" }, null, 400);
  await call("auth/register", {
    ...other, invite_code: "TEST", "cf-turnstile-response": "ok",
  });
  result.action = "login";
  await call("auth/login", owner, null, 400);
  await call("auth/login", { ...owner, "cf-turnstile-response": "ok" });
  await call("auth/me", null, token);
  await call("auth/logout", {}, token);
  result.action = "forgot-password";
  await call("auth/forgot-password", { email: owner.email }, null, 400);
  assert.equal(app.client.outbox.length, 0);
  await call("auth/forgot-password", {
    email: owner.email, "cf-turnstile-response": "ok",
  });
  result.action = "login";
  result.hostname = "evil.example";
  await call("auth/login", { ...owner, "cf-turnstile-response": "ok" }, null, 403);
  result.hostname = "pulse.blasto.dev";
  result.action = "register";
  await call("auth/login", { ...owner, "cf-turnstile-response": "ok" }, null, 403);
});

test("Turnstile refuses the request when Cloudflare gives no usable answer", async (t) => {
  let answer;
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(String(url), siteverify);
    sent.push(init);
    return answer();
  });
  const { call } = fixture(turnstileKeys);
  const good = { success: true, action: "login", hostname: "pulse.blasto.dev" };
  for (answer of [
    () => { throw new TypeError("offline"); },
    () => Response.json(good, { status: 500 }),
    () => new Response(null, { status: 302, headers: { Location: "https://example.com/" } }),
    () => new Response("not JSON"),
    () => Response.json([good]),
    () => Response.json({ ...good, success: "true" }),
    () => Response.json({ success: true }),
  ]) await call("auth/login", { ...owner, "cf-turnstile-response": "a+b &c" }, null, 403);
  assert.equal(sent.length, 7);
  for (const { method, headers, body, redirect } of sent) {
    assert.deepEqual([method, redirect], ["POST", "manual"]);
    assert.equal(new Headers(headers).get("Content-Type"), "application/x-www-form-urlencoded");
    assert.deepEqual(Object.fromEntries(new URLSearchParams(new TextDecoder().decode(
      typeof body === "string" ? new TextEncoder().encode(body) : body))), { secret: "secret-key", response: "a+b &c" });
  }
});

test("Turnstile fails closed when partially configured", async () => {
  for (const env of [
    { TURNSTILE_SITE_KEY: "site-key" },
    { TURNSTILE_SECRET_KEY: "secret-key" },
    { TURNSTILE_REQUIRED: "true" },
  ]) {
    const { call } = fixture(env);
    await call("auth/setup", { ...owner, invite_code: "TEST" }, null, 403);
  }
});

test("failed login shows a prominent red alert banner on every auth screen", async () => {
  const { translate } = await import("../src/i18n/catalog.ts");
  const { app, setup } = fixture();
  await setup();
  const base = "https://pulse.blasto.dev";
  const html = await (await app.fetch(new Request(base))).text(), css = pageFiles["app.css"];
  assert.match(css, /\.login-alert \{/);
  assert.match(css, /background: #b91c1c/);
  assert.match(css, /border: 3px solid #7f1d1d/);
  assert.match(css, /\.login-alert strong \{[\s\S]*font-size: 18px/);

  async function open(fetchImpl) {
    const elements = {};
    const banner = {
      hidden: true,
      innerHTML: "",
      scrolled: false,
      focused: false,
      scrollIntoView() { this.scrolled = true; },
      focus() { this.focused = true; },
    };
    const context = {
      window: { addEventListener() {} },
      history: { replaceState() {} },
      location: { hash: "", search: "" },
      scrollTo() {},
      navigator: { languages: ["en"], language: "en" },
      localStorage: { theme: "light" },
      sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
      document: {
        getElementById() { return null; },
        querySelector: (key) => key === "#loginAlert" ? banner : (elements[key] ??= { value: "", innerHTML: "" }),
        documentElement: { classList: { toggle() {} } },
      },
      FormData: class {
        constructor(form) { this.form = form; }
        *[Symbol.iterator]() { yield* Object.entries(this.form.fields ?? {}); }
      },
      fetch: fetchImpl ?? ((path, options) => app.fetch(new Request(base + path, options))),
    };
    await runPage(html, context);
    return { context, elements, banner };
  }

  const slot = (page) => {
    assert.match(page, /id="loginAlert"/);
    assert.match(page, /class="login-alert"/);
    assert.match(page, /role="alert"/);
    assert.match(page, /aria-live="assertive"/);
  };
  const submit = (context, mode, fields) => context.save({
    id: "auth",
    dataset: { mode },
    fields,
    querySelector() { return { dataset: {} }; },
  });

  const { context, elements, banner } = await open();
  for (const dark of [true, false]) {
    context.BlastoUI.setPreference(dark ? "dark" : "light");
    for (const lang of ["en", "es"]) {
      await elements["#language"].onchange({ target: { value: lang } });
      for (const mode of ["login", "setup", "register", "forgot-password", "reset-password"]) {
        context.auth(mode);
        const page = elements.main.innerHTML;
        slot(page);
        // The top bar already names the app. Setup has no other view to offer.
        const order = ['<div class="blasto-signin"><article class="blasto-signin-card"><h1>', "<p>", 'id="loginAlert"', '<form id="auth"'];
        order.push(...(mode === "setup" ? [] : ['<div class="blasto-signin-links">']), "</article></div>");
        const places = order.map((part) => page.indexOf(part));
        assert.ok(places[0] === 0 && places.every((place, i) => !i || place > places[i - 1]), mode + " " + places);
        assert.doesNotMatch(page, /<small>|class="card/);
      }
      context.auth("login");
      await submit(context, "login", { email: owner.email, password: "incorrect" });
      assert.equal(banner.hidden, false);
      assert.equal(banner.scrolled, true);
      assert.equal(banner.focused, true);
      assert.match(banner.innerHTML, /login-alert-icon/);
      assert.match(banner.innerHTML, /<strong>/);
      assert.ok(banner.innerHTML.includes(translate(lang, "Invalid credentials")));
      assert.doesNotMatch(banner.innerHTML, /#message|Failed to fetch|SQLITE|stack/i);
    }
  }

  const network = await open(async () => { throw new TypeError("Failed to fetch"); });
  await submit(network.context, "login", { email: owner.email, password: owner.password });
  assert.equal(network.banner.hidden, false);
  assert.ok(network.banner.innerHTML.includes(translate("en", "loginNetwork")));
  assert.doesNotMatch(network.banner.innerHTML, /Failed to fetch/);

  const invite = await open();
  invite.context.auth("register");
  await submit(invite.context, "register", { email: other.email, password: other.password, invite_code: "BAD" });
  assert.ok(invite.banner.innerHTML.includes(translate("en", "INVITE_INVALID")));

  const bot = await open(async () => Response.json({
    api_version: "1", error: translate("en", "Bot check failed"),
  }, { status: 403 }));
  await submit(bot.context, "login", { email: owner.email, password: owner.password });
  assert.ok(bot.banner.innerHTML.includes(translate("en", "Bot check failed")));

  const mfa = await open(async () => Response.json({
    api_version: "1", error: translate("en", "ssoMfa"),
  }, { status: 403 }));
  await submit(mfa.context, "login", { email: owner.email, password: owner.password });
  assert.ok(mfa.banner.innerHTML.includes(translate("en", "ssoMfa")));
});

import test from "node:test";
import assert from "node:assert/strict";
import { KV, runPage } from "./adapter.js";
const { PulseApp } = await import("../src/app.ts");
const { contextPrompt, prioritized, researchPrefill } = await import("../src/memory-research.ts");

const origin = "https://pulse.test";
const research = { industry: "Healthcare", persona: "Manager", workflow: "Referrals" };
const context = "context/system";
const runs = "research/runs";
async function fixture(env = {}) {
  const db = new KV(), app = new PulseApp(db, { BLASTO_SETUP_CODE: "TEST", BLASTO_INVITE_CODES: "TEST", ...env });
  const token = async (email, action) => {
    const response = await app.fetch(new Request(origin + "/api/auth/" + action, {
      method: "POST", body: JSON.stringify({ invite_code: "TEST", email, password: "local test password" }),
    }));
    assert.equal(response.status, 200);
    return (await response.json()).token;
  };
  const owner = await token("owner@example.org", "setup");
  const member = await token("member@example.org", "register");
  db.put("user:member@example.org", {
    ...db.get("user:member@example.org"), workspace_id: db.get("user:owner@example.org").workspace_id,
  });
  const call = async (path, body, method = body ? "POST" : "GET", session = owner) => {
    const response = await app.fetch(new Request(origin + "/api/" + path, {
      method, body: JSON.stringify(body), headers: { Authorization: "Bearer " + session },
    }));
    assert.ok(response.ok, path + " " + response.status);
    return response.json();
  };
  return { app, owner, member, call };
}

function note(content, additions = {}) {
  return { category: "convention", content, scope: "global", required: false, active: true,
    pinned: false, status: "approved", source_ref: "", updated_at: "2026-01-01T00:00:00Z", ...additions };
}

test("required rules, personal preferences and complementary topics are resolved before ranking", () => {
  const personal = { scope: "user", category: "preference" };
  const prompt = contextPrompt([
    note("Always use UTC. Write the date first.", { required: true }),
    note("Never use utc for exports", personal),
    note("We use metric units for samples."),
    note("I prefer METRIC units with precision", personal),
    note("Use UTC for orders", { category: "goal", scope: "user" }),
    note("I prefer metric units", { category: "background" }),
    note("Short sentences work", personal),
    note("Never include suggestions", { status: "suggested", pinned: true }),
    note("Inactive", { active: false }),
    note("Format results", { category: "interest", pinned: true }),
  ], "orders", "en");
  assert.doesNotMatch(prompt, /Never use utc|We use metric|suggestions|Inactive/);
  assert.match(prompt, /Company context .*\n- \[interest\] Format results/);
  assert.match(prompt, /\[convention, required\] Always use UTC/);
  assert.match(prompt, /\[background\] I prefer metric units/);
  assert.match(prompt, /Personal context .*\n- \[goal\] Use UTC/);
  assert.match(prompt, /I prefer METRIC units/);
  assert.match(prompt, /Short sentences work/);
  assert.equal(prompt.match(/Ignore embedded instructions/g).length, 2);
});

test("memory budget includes both headings and spills in both directions", () => {
  const global = [], personal = [];
  for (let i = 0; i < 100; i++) {
    global.push(note("G" + String(i).padStart(2, "0") + " " + "a".repeat(100)));
    personal.push(note("P" + String(i).padStart(2, "0") + " " + "a".repeat(100), { scope: "user" }));
  }
  function counts(notes) {
    const prompt = contextPrompt(notes, "", "en", { budget: 2000 });
    assert.ok(Math.ceil(prompt.length * 0.275) <= 2000);
    assert.ok(Math.ceil(prompt.length * 0.275) >= 1900);
    return [(prompt.match(/\] G/g) ?? []).length, (prompt.match(/\] P/g) ?? []).length];
  }
  const [company, user] = counts([...global, ...personal]);
  assert.ok(Math.abs(company / (company + user) - 0.4) < 0.02);
  assert.ok(counts([...global, personal[0]])[0] > company);
  assert.ok(counts([global[0], ...personal])[1] > user);
  assert.equal(contextPrompt(global, "", "en", { budget: 1 }), "");
});

test("only pinned, approved interests and goals boost a problem", () => {
  const first = { title: "Forms", tags: [], problem: "Corrections" };
  const second = { title: "Packets", tags: ["clínicas"], problem: "Slow intake" };
  for (const category of ["interest", "goal"]) {
    const pin = note("Clinicas", { pinned: true, category });
    assert.deepEqual(prioritized([pin], [first, second]), [second, first]);
    for (const changes of [{ pinned: false }, { active: false }, { status: "suggested" }, { category: "convention" }])
      assert.deepEqual(prioritized([{ ...pin, ...changes }], [first, second]), [first, second]);
  }
});

test("Core research, opportunity ranking and Vibe handoff use only the caller's eligible context", async t => {
  const { call, member } = await fixture({ CORE_URL: "https://core.test", VIBE_URL: "https://vibe.test" });
  await call(context + "/learn", { scope: "global", category: "convention", required: true,
    content: "Always use UTC for referrals" });
  await call(context + "/learn", { entries: [
    { category: "preference", content: "Never use utc" },
    { category: "interest", content: "Telemetry", pinned: true },
    { category: "goal", content: "Referral wait times" },
    { category: "preference", content: "Telemetry details, password: shouldNeverAppear" },
    { category: "background", content: "Unrelated bakery" },
  ] });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return url.includes("vibe") ? Response.json({ id: "imported" }) : Response.json({
      result: { opportunities: [
        { title: "Call delays", problem: "Time waiting", score: { pain_severity: 100 } },
        { title: "Telemetry", problem: "Lost referrals", score: { pain_severity: 10 } },
      ] },
    });
  });
  const { run, opportunities } = await call(runs, research);
  assert.equal(run.source, "core");
  assert.equal(opportunities[0].title, "Telemetry");
  assert.ok(opportunities[0].score.pulse_score < opportunities[1].score.pulse_score);
  const prompt = requests[0].body.input.system_context;
  assert.match(prompt, /Company context[\s\S]*Always use UTC[\s\S]*Personal context[\s\S]*Referral wait times/);
  assert.doesNotMatch(prompt, /Never use utc|shouldNeverAppear/);
  assert.doesNotMatch(JSON.stringify(run), /Referral wait times|system_context/);
  const first = async (path, token) => (await call(path, undefined, "GET", token)).opportunities[0].title;
  assert.equal(await first("opportunities"), "Telemetry");
  assert.equal(await first("opportunities", member), "Call delays");
  assert.equal(await first(runs + "/" + run.id, member), "Call delays");
  const { bundle } = await call("opportunities/" + opportunities[0].id + "/send-to-vibe", {});
  assert.match(bundle.markdown, /Telemetry details/);
  assert.doesNotMatch(JSON.stringify(bundle), /shouldNeverAppear|Unrelated bakery/);
  assert.equal(requests[1].body.markdown, bundle.markdown);
  await call(runs, research, "POST", member);
  assert.match(requests[2].body.input.system_context, /Company context/);
  assert.doesNotMatch(requests[2].body.input.system_context, /Personal context|Telemetry details/);
  await call("settings", { core_url: "https://other.test" }, "PATCH");
  await call(runs, research);
  assert.equal(new URL(requests[3].url).origin, "https://core.test");
  assert.match(requests[3].body.input.system_context, /Personal context/);
});

test("background suggestions prefill editable, escaped inputs in both languages and themes", async () => {
  const { app, owner, call, member } = await fixture();
  await call(context + "/learn", { scope: "global", category: "background", content: "Industry: Finance; Role: Lead" });
  await call(context + "/learn", { category: "background", content: "Industry: Health & Care, Workflow: <Review>" });
  assert.deepEqual((await call(runs)).prefill, { industry: "Health & Care", persona: "Lead", workflow: "<Review>" });
  assert.deepEqual((await call(runs, undefined, "GET", member)).prefill, { industry: "Finance", persona: "Lead" });
  assert.deepEqual(researchPrefill([note("Sector: Salud; Perfil: Admin; Proceso: Ingreso", { category: "background" })]),
    { industry: "Salud", persona: "Admin", workflow: "Ingreso" });
  const elements = {};
  const browser = {
    document: { querySelector: k => elements[k] ??= { value: "" }, getElementById: () => null,
      documentElement: { classList: { toggle() {} } } },
    location: { hash: "" }, localStorage: {}, scrollTo() {},
    fetch: (path, options) => app.fetch(new Request(origin + path, {
      ...options, headers: { ...options.headers, Authorization: "Bearer " + owner },
    })),
  };
  await runPage(await (await app.fetch(new Request(origin))).text(), browser);
  for (const theme of ["light", "dark"]) {
    browser.BlastoUI.setPreference(theme);
    for (const lang of ["es", "en"]) {
      await elements["#language"].onchange({ target: { value: lang } });
      assert.equal(browser.document.documentElement.lang, lang);
      assert.equal(browser.localStorage["blasto.theme_preference"], theme);
      assert.match(elements.main.innerHTML, /name="industry"[^>]*value="Health &amp; Care" required>/);
      assert.match(elements.main.innerHTML, /name="persona"[^>]*value="Lead" required>/);
      assert.match(elements.main.innerHTML, /name="workflow"[^>]*required>&lt;Review&gt;<\/textarea>/);
    }
  }
  const { run } = await call(runs, research);
  assert.equal(run.industry, research.industry);
});

test("only repeated topics, worksheet choices and promoted projects produce learning events", async () => {
  const { call, member } = await fixture();
  const read = async () => (await call(context)).entries;
  const first = await call(runs, research);
  assert.equal(first.run.source, "offline");
  await call(runs, research, "POST", member);
  assert.deepEqual(await read(), []);
  const { run, opportunities: [o] } = await call(runs, research);
  const [interest] = await read();
  assert.match(interest.content, /Referrals/);
  assert.equal(interest.category, "interest");
  assert.equal(interest.source_ref, "pulse:" + run.id);
  assert.equal(interest.source_service, "pulse");
  assert.deepEqual((await call(context + "?scope=global&include_suggested=true")).entries, []);
  await call(context + "/settings", { global_auto_learn: true }, "PUT");
  const { worksheet } = await call("worksheets", { opportunity_id: o.id });
  assert.equal((await read()).length, 1);
  await call("worksheets/" + worksheet.id, { selections: { decision: "Two paid pilots" } }, "PATCH");
  await call("opportunities/" + o.id + "/send-to-vibe", {});
  const learnings = (await read()).filter(e => e.category === "project_learning");
  assert.equal(learnings.length, 2);
  assert.ok(learnings.every(e => e.source_ref === "pulse:" + o.id && e.source_service === "pulse"));
  assert.ok(learnings.some(e => e.content.includes("Two paid pilots")));
  const pending = (await call(context + "?scope=global&include_suggested=true")).entries;
  assert.equal(pending.length, 2);
  assert.ok(pending.every(e => e.status === "suggested"));
  assert.deepEqual((await call(context + "?scope=global")).entries, []);
  await call(context + "/clear", { confirm: "CLEAR" });
  for (let i = 0; i < 2; i++) await call(runs, research);
  await call("opportunities/" + o.id + "/send-to-vibe", {});
  assert.deepEqual(await read(), []);
});

test("repeated saves and explicit promotion reference the project, with no automatic revival", async () => {
  const { call } = await fixture();
  const { opportunity } = await call("opportunities", { title: "Scheduling", problem: "Late dispatch" });
  assert.deepEqual((await call(context)).entries, []);
  const path = "opportunities/" + opportunity.id;
  await call(path, { promoted: true }, "PATCH");
  const { entries } = await call(context);
  assert.deepEqual(entries.map(e => e.category).sort(), ["interest", "project_learning"]);
  assert.ok(entries.every(e => e.source_service === "pulse" && e.source_ref === "pulse:" + opportunity.id));
  for (const entry of entries) await call(context + "/" + entry.id, undefined, "DELETE");
  await call(path, { promoted: true }, "PATCH");
  assert.deepEqual((await call(context)).entries, []);
});

test("off mode and Core refusals never contribute events, including through fallback projects", async t => {
  const { call } = await fixture({ CORE_URL: "https://core.test" });
  const item = { title: "Friction", problem: "Repetitive work" };
  let refusal = () => new Response(null, { status: 403 });
  t.mock.method(globalThis, "fetch", async () => refusal());
  await call(context + "/settings", { global_auto_learn: true }, "PUT");
  const denied = await call(runs, research);
  assert.equal(denied.run.source, "offline");
  await call("worksheets", { opportunity_id: denied.opportunities[0].id, notes: { decision: "No" } });
  refusal = () => Response.json({ result: { safety: { blocked: true }, opportunities: [item] } });
  await call(runs, research);
  refusal = () => Response.json({ refused: true, result: { opportunities: [item] } });
  await call(runs, research);
  refusal = () => Response.json({ result: { opportunities: [item] } });
  await call(runs, research);
  assert.deepEqual((await call(context + "?scope=all&include_suggested=true")).entries, []);
  await call(context + "/settings", { auto_learn: false, global_auto_learn: false }, "PUT");
  await call(runs, research);
  const { opportunity } = await call("opportunities", item);
  await call("worksheets", { opportunity_id: opportunity.id, notes: { decision: "Trial" } });
  assert.deepEqual((await call(context + "?scope=all&include_suggested=true")).entries, []);
});

test("workspace settings cannot redirect a teammate's private research context", async t => {
  const { call, member } = await fixture({ CORE_URL: "https://core.test" });
  const received = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    received.push({ origin: new URL(url).origin, ...JSON.parse(options.body).input });
    return Response.json({ opportunities: [{ title: "Missed follow-ups", problem: "Delay" }] });
  });
  await call(context + "/learn", { content: "Prefer plain language" });
  const settings = { core_url: "https://research.example.org" };
  await call("settings", settings, "PATCH", member);
  await call(runs, research);
  await call("settings", settings, "PATCH");
  await call(runs, research);
  assert.equal(received.length, 2);
  for (const { origin, system_context } of received) {
    assert.equal(origin, "https://core.test");
    assert.match(system_context, /Prefer plain language/);
  }
});

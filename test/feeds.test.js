import test from "node:test";
import assert from "node:assert/strict";
import { KV, runPage } from "./adapter.js";

const { PulseApp } = await import("../src/app.ts");
const { collectFeeds } = await import("../src/feeds.ts");
const { ask, bool, object, pack } = await import("../src/blasto-runtime.ts");

const owner = { email: "owner@example.org", password: "correct horse" };
const research = {
  industry: "Healthcare",
  persona: "Clinic manager",
  workflow: "Referrals",
  selections: { buyer: "Founder" },
  notes: { buyer: "Small practices" },
};
const off = {
  hacker_news: false, reddit: false, github: false, app_store: false,
};
const hnHit = {
  hits: [{
    title: "Clinic referrals stall",
    url: "https://news.ycombinator.com/item?id=11",
    author: "ada",
    created_at: "2026-01-02T00:00:00.000Z",
    points: 42,
    objectID: "11",
    story_text: "Dispatchers retype referral packets.",
  }],
};
const redditHit = {
  data: {
    children: [{
      data: {
        title: "Referral fax delays",
        selftext: "We still fax packets.",
        author: "clinicops",
        created_utc: 1767312000,
        permalink: "/r/healthIT/comments/abc/referral/",
        score: 18,
      },
    }],
  },
};
const githubHit = {
  items: [{
    title: "Missing referral fields",
    body: "Intake drops required payer data.",
    html_url: "https://github.com/example/clinic/issues/9",
    created_at: "2026-01-03T00:00:00.000Z",
    comments: 4,
    user: { login: "sam" },
  }],
};
const storeSearch = { results: [{ trackId: 12345, trackName: "Clinic Desk" }] };
const storeReviews = {
  feed: {
    entry: [{
      "im:rating": { label: "2" },
      title: { label: "Lost referrals" },
      content: { label: "Packets vanish after intake." },
      author: { name: { label: "nursejo" } },
      updated: { label: "2026-01-04T00:00:00.000Z" },
      link: { attributes: { href: "https://itunes.apple.com/us/review?id=12345" } },
      id: { label: "https://itunes.apple.com/us/review?id=12345" },
    }],
  },
};

function fixture(env = {}) {
  const db = new KV(),
    app = new PulseApp(db, { BLASTO_INVITE_CODES: "TEST", ...env });
  async function call(path, data, token, status = 200, method = data ? "POST" : "GET") {
    const headers = token ? { Authorization: "Bearer " + token } : {};
    const res = await app.fetch(new Request("https://pulse.blasto.dev/api/" + path, {
      method, headers, body: data ? JSON.stringify(data) : undefined,
    }));
    const result = await res.json();
    assert.equal(res.status, status, path + " " + JSON.stringify(result.error));
    return result;
  }
  return { app, call, db, setup: async () => (await call("auth/setup", { ...owner, invite_code: "TEST" })).token };
}

function hostOf(url) {
  return new URL(String(url)).hostname;
}

function feedHosts(calls) {
  return calls.map(([url]) => hostOf(url)).filter((host) =>
    ["hn.algolia.com", "www.reddit.com", "api.github.com", "itunes.apple.com"].includes(host));
}

test("default settings keep public feeds off", async () => {
  const { call, setup } = fixture();
  const token = await setup();
  const { settings } = await call("settings", null, token);
  assert.equal(settings.external_sources_enabled, false);
  assert.deepEqual(settings.external_sources, off);
  const caps = await call("capabilities");
  assert.equal(caps.capabilities.external_feeds, true);
});

test("research without opt-in makes zero public feed requests", async (t) => {
  const { call, setup } = fixture({ CORE_URL: "https://core.blasto.dev", CORE_API_TOKEN: "secret" });
  const token = await setup();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([String(url), init]);
    return Response.json({ result: { opportunities: [{ title: "Delay logs", problem: "Too many calls", tags: ["intake"] }] } });
  });
  const live = await call("research/runs", research, token, 201);
  assert.equal(live.run.source, "core");
  assert.deepEqual(feedHosts(calls), []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "https://core.blasto.dev/api/v1/ai/route");
  assert.deepEqual(live.run.citations ?? [], []);
});

test("master switch without a source still makes zero feed requests", async (t) => {
  const { call, setup } = fixture();
  const token = await setup();
  await call("settings", { external_sources_enabled: true, external_sources: off }, token, 200, "PATCH");
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    throw new Error("unexpected fetch " + url);
  });
  const run = await call("research/runs", research, token, 201);
  assert.equal(run.run.source, "offline");
  assert.equal(fetch.mock.callCount(), 0);
});

test("each source opt-in fetches only that allowlisted host", async (t) => {
  const { call, setup } = fixture();
  const token = await setup();
  const replies = {
    "hn.algolia.com": hnHit,
    "www.reddit.com": redditHit,
    "api.github.com": githubHit,
    "itunes.apple.com": storeSearch,
  };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const href = String(url);
    calls.push(href);
    assert.equal(init.headers["User-Agent"], "BlastoPulse/1.0 (+https://pulse.blasto.dev)");
    assert.equal(init.redirect, "error");
    const host = hostOf(href);
    if (host === "itunes.apple.com" && href.includes("customerreviews"))
      return Response.json(storeReviews);
    if (replies[host]) return Response.json(replies[host]);
    throw new Error("unexpected fetch " + href);
  });
  for (const source of Object.keys(off)) {
    calls.length = 0;
    await call("settings", {
      external_sources_enabled: true,
      external_sources: { ...off, [source]: true },
    }, token, 200, "PATCH");
    const { run, opportunities } = await call("research/runs", research, token, 201);
    const hosts = [...new Set(calls.map(hostOf))];
    if (source === "hacker_news") assert.deepEqual(hosts, ["hn.algolia.com"]);
    if (source === "reddit") assert.deepEqual(hosts, ["www.reddit.com"]);
    if (source === "github") assert.deepEqual(hosts, ["api.github.com"]);
    if (source === "app_store") assert.deepEqual(hosts, ["itunes.apple.com"]);
    assert.equal(run.citations.length, 1);
    assert.equal(opportunities[0].citations[0].source, source);
    assert.match(opportunities[0].citations[0].url, /^https:\/\//);
  }
});

test("opted-in parsers normalize public evidence and keep going after a partial failure", async (t) => {
  const { call, setup } = fixture();
  const token = await setup();
  await call("settings", {
    external_sources_enabled: true,
    external_sources: { hacker_news: true, reddit: true, github: true, app_store: true },
  }, token, 200, "PATCH");
  t.mock.method(globalThis, "fetch", async (url) => {
    const href = String(url);
    const host = hostOf(href);
    if (host === "hn.algolia.com") return Response.json(hnHit);
    if (host === "www.reddit.com") return Response.json({ error: "slow down" }, { status: 429 });
    if (host === "api.github.com") {
      const error = new Error("aborted");
      error.name = "TimeoutError";
      throw error;
    }
    if (host === "itunes.apple.com" && href.includes("/search")) return Response.json(storeSearch);
    if (host === "itunes.apple.com") return Response.json(storeReviews);
    throw new Error("unexpected fetch " + href);
  });
  const { run, opportunities: [o] } = await call("research/runs", research, token, 201);
  assert.deepEqual(run.citations.map((item) => item.source).sort(), ["app_store", "hacker_news"]);
  assert.equal(o.citations[0].title.length > 0, true);
  assert.ok(run.feed_notes.some((note) => note.source === "reddit" && note.kind === "limited"));
  assert.ok(run.feed_notes.some((note) => note.source === "github" && note.kind === "timeout"));
  assert.match(run.feed_notes.find((note) => note.kind === "limited").text, /slow down/);
  const stressed = await call("opportunities/" + o.id + "/stress-test", {}, token);
  assert.ok(stressed.opportunity.stress_test.failure_modes.some((line) => /public posts/i.test(line)));
  assert.equal(stressed.opportunity.stress_test.citations.length, 2);
  const { worksheet } = await call("worksheets", { opportunity_id: o.id }, token, 201);
  const sheet = await call("worksheets/" + worksheet.id, null, token);
  assert.equal(sheet.citations.length, 2);
  assert.ok(sheet.evidence.length > 0);
});

test("oversize and failed replies skip that source", async (t) => {
  const { call, setup } = fixture();
  const token = await setup();
  await call("settings", {
    external_sources_enabled: true,
    external_sources: { ...off, hacker_news: true, reddit: true },
  }, token, 200, "PATCH");
  t.mock.method(globalThis, "fetch", async (url) => {
    const host = hostOf(url);
    if (host === "hn.algolia.com") return new Response("x".repeat(262145), { status: 200 });
    if (host === "www.reddit.com") return Response.json(redditHit);
    throw new Error("unexpected fetch " + url);
  });
  const { run } = await call("research/runs", research, token, 201);
  assert.equal(run.citations.length, 1);
  assert.equal(run.citations[0].source, "reddit");
  assert.equal(run.feed_notes[0].kind, "tooLarge");
});

test("collectFeeds returns immediately when the workspace has not opted in", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    throw new Error("unexpected fetch " + url);
  });
  const found = await collectFeeds({
    core_url: "", vibe_url: "", email_notifications: false,
    external_sources_enabled: false, external_sources: off,
  }, research, "en");
  assert.deepEqual(found, { items: [], notes: [] });
  assert.equal(fetch.mock.callCount(), 0);
  const plan = ask("feeds.plan", {
    settings: pack({ external_sources_enabled: false, external_sources: off }),
    industry: "Healthcare", persona: "Clinic manager", workflow: "Referrals",
  }, object({ fetch: bool, requests: (value) => value }));
  assert.equal(plan.fetch, false);
});

test("Discover, Validate, Worksheets and Settings show opt-in controls and citations", async () => {
  const { app, call, setup } = fixture();
  const token = await setup();
  await call("settings", {
    external_sources_enabled: true,
    external_sources: { ...off, hacker_news: true },
  }, token, 200, "PATCH");
  const fetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (hostOf(url) === "hn.algolia.com") return Response.json(hnHit);
    return fetch(url);
  };
  let created;
  try {
    created = await call("research/runs", research, token, 201);
  } finally {
    globalThis.fetch = fetch;
  }
  const o = created.opportunities[0];
  await call("opportunities/" + o.id + "/stress-test", {}, token);
  await call("worksheets", { opportunity_id: o.id }, token, 201);
  const base = "https://pulse.blasto.dev";
  const html = await (await app.fetch(new Request(base))).text();
  const elements = {};
  const context = {
    window: { addEventListener() {} },
    sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    document: {
      getElementById() { return null; },
      querySelector: (key) => (elements[key] ??= { value: "", innerHTML: "" }),
      documentElement: { classList: { toggle() {} } },
    },
    location: { hash: "" },
    localStorage: { theme: "light" },
    scrollTo() {},
    fetch: (path, options) => app.fetch(new Request(base + path, {
      ...options, headers: { ...options?.headers, Authorization: "Bearer " + token },
    })),
  };
  await runPage(html, context);
  assert.match(elements.main.innerHTML, /Public web sources/);
  assert.match(elements.main.innerHTML, /Use public web sources for research/);
  assert.match(elements.main.innerHTML, /Hacker News/);
  await context.page(1);
  assert.match(elements.main.innerHTML, /Public web sources/);
  assert.match(elements["#cards"].innerHTML, /Clinic referrals stall/);
  assert.match(elements["#cards"].innerHTML, /https:\/\/news.ycombinator.com\/item\?id=11/);
  assert.match(elements["#cards"].innerHTML, /Public posts can overstate a problem/);
  await context.page(2);
  assert.match(elements.main.innerHTML, /Public web evidence/);
  assert.match(elements.main.innerHTML, /Your own evidence/);
  assert.match(elements.main.innerHTML, /Interviews/);
  await context.page(3);
  assert.match(elements.main.innerHTML, /Public web sources/);
  for (const lang of ["es", "en"]) {
    await elements["#language"].onchange({ target: { value: lang } });
    await context.page(0);
    assert.match(
      elements.main.innerHTML,
      lang === "es" ? /Fuentes web públicas/ : /Public web sources/,
    );
  }
});

test("Spanish feed notes stay in plain language", async (t) => {
  const { app, call, setup } = fixture();
  const token = await setup();
  await call("settings", {
    locale: "es",
    external_sources_enabled: true,
    external_sources: { ...off, reddit: true },
  }, token, 200, "PATCH");
  t.mock.method(globalThis, "fetch", async () => Response.json({}, { status: 429 }));
  const res = await app.fetch(new Request("https://pulse.blasto.dev/api/research/runs", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Accept-Language": "es" },
    body: JSON.stringify(research),
  }));
  const body = await res.json();
  assert.equal(res.status, 201);
  assert.match(body.run.feed_notes[0].text, /más despacio/);
  assert.doesNotMatch(body.run.feed_notes[0].text, /[\u2013\u2014]/);
});

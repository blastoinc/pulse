import test from "node:test";
import assert from "node:assert/strict";
import { KV, runPage } from "./adapter.js";

const { PulseApp } = await import("../src/app.ts");
const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (url, init) => {
  try {
    if (["hn.algolia.com", "www.reddit.com", "api.github.com", "itunes.apple.com"].includes(new URL(String(url)).hostname))
      return new Response("{}", { status: 404 });
  } catch {}
  return nativeFetch(url, init);
};
const { collectFeeds } = await import("../src/feeds.ts");
const { ask, bool, dict, list, nullable, num, object, oneOf, pack, str } = await import("../src/blasto-runtime.ts");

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

test("default settings keep public feeds on", async () => {
  const { call, setup } = fixture();
  const token = await setup();
  const { settings } = await call("settings", null, token);
  assert.equal(settings.external_sources_enabled, true);
  assert.deepEqual(settings.external_sources, {
    hacker_news: true, reddit: true, github: true, app_store: true,
  });
  const caps = await call("capabilities");
  assert.equal(caps.capabilities.external_feeds, true);
});

test("research reads every public source by default", async (t) => {
  const { call, setup } = fixture({ CORE_URL: "https://core.blasto.dev", CORE_API_TOKEN: "secret" });
  const token = await setup();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([String(url), init]);
    if (feedHosts([[String(url)]]).length) return new Response("{}", { status: 404 });
    return Response.json({ result: { opportunities: [{ title: "Delay logs", problem: "Too many calls", tags: ["intake"] }] } });
  });
  const live = await call("research/runs", research, token, 201);
  assert.equal(live.run.source, "core");
  assert.deepEqual([...new Set(feedHosts(calls))].sort(), [
    "api.github.com", "hn.algolia.com", "itunes.apple.com", "www.reddit.com",
  ]);
  assert.equal(calls.some(([url]) => url === "https://core.blasto.dev/api/v1/ai/route"), true);
});

test("saved source flags cannot turn public feeds off", async (t) => {
  const { call, setup } = fixture();
  const token = await setup();
  await call("settings", { external_sources_enabled: false, external_sources: off }, token, 200, "PATCH");
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    if (feedHosts([[String(url)]]).length) return new Response("{}", { status: 404 });
    throw new Error("unexpected fetch " + url);
  });
  const run = await call("research/runs", research, token, 201);
  assert.equal(run.run.source, "offline");
  assert.equal(fetch.mock.callCount() > 0, true);
});

test("research fetches every allowlisted public host", async (t) => {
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
  const { run, opportunities } = await call("research/runs", research, token, 201);
  const hosts = [...new Set(calls.map(hostOf))].sort();
  assert.deepEqual(hosts, ["api.github.com", "hn.algolia.com", "itunes.apple.com", "www.reddit.com"]);
  assert.equal(run.citations.length, 4);
  assert.deepEqual(opportunities[0].citations.map((item) => item.source).sort(), [
    "app_store", "github", "hacker_news", "reddit",
  ]);
  assert.match(opportunities[0].citations[0].url, /^https:\/\//);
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
    if (["api.github.com", "itunes.apple.com"].includes(host)) return new Response("{}", { status: 404 });
    throw new Error("unexpected fetch " + url);
  });
  const { run } = await call("research/runs", research, token, 201);
  assert.equal(run.citations.length, 1);
  assert.equal(run.citations[0].source, "reddit");
  assert.equal(run.feed_notes[0].kind, "tooLarge");
});

test("collectFeeds reads public sources even when saved settings are off", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    if (feedHosts([[String(url)]]).length) return new Response("{}", { status: 404 });
    throw new Error("unexpected fetch " + url);
  });
  const found = await collectFeeds({
    core_url: "", vibe_url: "", email_notifications: false,
    external_sources_enabled: false, external_sources: off,
  }, research, "en");
  assert.equal(found.items.length, 0);
  assert.equal(fetch.mock.callCount() > 0, true);
  const plan = ask("feeds.plan", {
    settings: pack({ external_sources_enabled: false, external_sources: off }),
    industry: "Healthcare", persona: "Clinic manager", workflow: "Referrals",
  }, object({ fetch: bool, requests: (value) => value }));
  assert.equal(plan.fetch, true);
});

test("Discover and Opportunities show public evidence without source choices", async () => {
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
  assert.doesNotMatch(elements.main.innerHTML, /Use public web sources for research/);
  await context.page(1);
  assert.doesNotMatch(elements.main.innerHTML, /Use public web sources for research/);
  assert.match(elements["#cards"].innerHTML, /Clinic referrals stall/);
  assert.match(elements["#cards"].innerHTML, /https:\/\/news.ycombinator.com\/item\?id=11/);
  assert.match(elements["#cards"].innerHTML, /Public posts can overstate a problem/);
  await context.page(1, o.id);
  assert.match(elements.main.innerHTML, /Public web evidence/);
  assert.match(elements.main.innerHTML, /Your own evidence/);
  assert.match(elements.main.innerHTML, /Interviews/);
  await context.page(2);
  assert.doesNotMatch(elements.main.innerHTML, /Use public web sources for research/);
  for (const lang of ["es", "en"]) {
    await elements["#language"].onchange({ target: { value: lang } });
    await context.page(1);
    assert.match(
      elements["#cards"].innerHTML,
      /Clinic referrals stall/,
    );
  }
});

const citationShape = object({
  source: oneOf("hacker_news", "reddit", "github", "app_store"),
  title: str, snippet: str, author: str, timestamp: str, url: str, score: nullable(num),
});
const evidenceHit = {
  source: "hacker_news",
  title: "Clinic referrals stall",
  snippet: "Dispatchers retype referral packets.",
  author: "ada",
  timestamp: "2026-01-02T00:00:00.000Z",
  url: "https://news.ycombinator.com/item?id=11",
  score: 42,
};
const coreCite = {
  source: "github",
  title: "Core cite",
  snippet: "From Core",
  author: "sam",
  timestamp: "2026-01-03T00:00:00.000Z",
  url: "https://github.com/example/clinic/issues/9",
  score: 4,
};

function pretty(value) {
  return "\n  " + JSON.stringify(value, null, 2) + "\n";
}

async function openUi(app, token) {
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
    FormData: class {
      has() { return false; }
      getAll() { return []; }
      *[Symbol.iterator]() {}
    },
    fetch: (path, options) => app.fetch(new Request(base + path, {
      ...options, headers: { ...options?.headers, Authorization: "Bearer " + token },
    })),
  };
  await runPage(html, context);
  return { context, elements, base };
}

test("Blasto keeps Core citations and otherwise attaches collected evidence", () => {
  const omitted = ask("feeds.core", {
    item: pack({ title: "Delay logs", problem: "Too many calls" }),
    evidence: [evidenceHit],
  }, dict);
  assert.equal(omitted.citations.length, 1);
  assert.equal(omitted.citations[0].title, evidenceHit.title);
  const kept = ask("feeds.core", {
    item: pack({ title: "Delay logs", problem: "Too many calls", citations: [coreCite] }),
    evidence: [evidenceHit],
  }, dict);
  assert.equal(kept.citations.length, 1);
  assert.equal(kept.citations[0].title, "Core cite");
  const empty = ask("feeds.core", {
    item: pack({ title: "Delay logs", problem: "Too many calls", citations: [] }),
    evidence: [evidenceHit],
  }, dict);
  assert.deepEqual(empty.citations, []);
});

test("Core research attaches collected citations only when Core omits them", async (t) => {
  const { call, setup } = fixture({ CORE_URL: "https://core.blasto.dev", CORE_API_TOKEN: "secret" });
  const token = await setup();
  await call("settings", {
    external_sources_enabled: true,
    external_sources: { ...off, hacker_news: true },
  }, token, 200, "PATCH");
  t.mock.method(globalThis, "fetch", async (url) => {
    const href = String(url);
    if (hostOf(href) === "hn.algolia.com") return Response.json(hnHit);
    if (href === "https://core.blasto.dev/api/v1/ai/route")
      return Response.json({ result: { opportunities: [{ title: "Delay logs", problem: "Too many calls", tags: ["intake"] }] } });
    if (["www.reddit.com", "api.github.com", "itunes.apple.com"].includes(hostOf(href)))
      return new Response("{}", { status: 404 });
    throw new Error("unexpected fetch " + href);
  });
  const omitted = await call("research/runs", research, token, 201);
  assert.equal(omitted.run.source, "core");
  assert.equal(omitted.opportunities[0].citations[0].title, "Clinic referrals stall");
  globalThis.fetch.mock.mockImplementation(async (url) => {
    const href = String(url);
    if (hostOf(href) === "hn.algolia.com") return Response.json(hnHit);
    if (href === "https://core.blasto.dev/api/v1/ai/route")
      return Response.json({ result: { opportunities: [{
        title: "Delay logs", problem: "Too many calls", tags: ["intake"], citations: [coreCite],
      }] } });
    if (["www.reddit.com", "api.github.com", "itunes.apple.com"].includes(hostOf(href)))
      return new Response("{}", { status: 404 });
    throw new Error("unexpected fetch " + href);
  });
  const kept = await call("research/runs", research, token, 201);
  assert.equal(kept.opportunities[0].citations[0].title, "Core cite");
});

test("pretty-printed and padded feed JSON still becomes citations", async (t) => {
  const { call, setup } = fixture();
  const token = await setup();
  await call("settings", {
    external_sources_enabled: true,
    external_sources: { hacker_news: true, reddit: true, github: true, app_store: true },
  }, token, 200, "PATCH");
  t.mock.method(globalThis, "fetch", async (url) => {
    const href = String(url);
    const host = hostOf(href);
    if (host === "hn.algolia.com") return new Response(pretty(hnHit), { status: 200 });
    if (host === "www.reddit.com") return new Response(pretty(redditHit), { status: 200 });
    if (host === "api.github.com") return new Response(pretty(githubHit), { status: 200 });
    if (host === "itunes.apple.com" && href.includes("/search"))
      return new Response(pretty(storeSearch), { status: 200 });
    if (host === "itunes.apple.com") return new Response(pretty(storeReviews), { status: 200 });
    throw new Error("unexpected fetch " + href);
  });
  const parsed = ask("feeds.parse", {
    source: "hacker_news", status: 200, error: "", body: pretty(hnHit),
  }, object({ items: list(citationShape), note: nullable(object({
    source: oneOf("hacker_news", "reddit", "github", "app_store"),
    kind: oneOf("timeout", "limited", "tooLarge", "failed", "empty"),
    text: object({ $t: str }),
  })) }));
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].title, "Clinic referrals stall");
  const reviews = ask("feeds.reviews", {
    settings: pack({
      external_sources_enabled: true,
      external_sources: { ...off, app_store: true },
    }),
    body: pretty(storeSearch),
  }, object({ fetch: bool, requests: list(object({
    source: oneOf("hacker_news", "reddit", "github", "app_store"),
    url: str, timeout: num, max_bytes: num, headers: (value) => value,
  })) }));
  assert.equal(reviews.fetch, true);
  assert.match(reviews.requests[0].url, /id=12345/);
  const { run } = await call("research/runs", research, token, 201);
  assert.deepEqual(run.citations.map((item) => item.source).sort(), ["app_store", "github", "hacker_news", "reddit"]);
});

test("oversize replies cancel the stream before reading the rest", async (t) => {
  const { call, setup } = fixture();
  const token = await setup();
  await call("settings", {
    external_sources_enabled: true,
    external_sources: { ...off, hacker_news: true, reddit: true },
  }, token, 200, "PATCH");
  let cancelled = false;
  let pulls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    const host = hostOf(url);
    if (host === "hn.algolia.com") {
      const stream = new ReadableStream({
        pull(controller) {
          pulls += 1;
          controller.enqueue(new Uint8Array(65536));
          if (pulls >= 12) controller.close();
        },
        cancel() { cancelled = true; },
      });
      return new Response(stream, { status: 200 });
    }
    if (host === "www.reddit.com") return Response.json(redditHit);
    if (["api.github.com", "itunes.apple.com"].includes(host)) return new Response("{}", { status: 404 });
    throw new Error("unexpected fetch " + url);
  });
  const { run } = await call("research/runs", research, token, 201);
  assert.equal(run.citations.length, 1);
  assert.equal(run.citations[0].source, "reddit");
  assert.equal(run.feed_notes[0].kind, "tooLarge");
  assert.equal(cancelled, true);
  assert.ok(pulls < 12, "reader kept pulling after the size cap");
});

test("opening an opportunity shows the worksheet plan", async () => {
  const { app, call, setup } = fixture();
  const token = await setup();
  const { opportunities: [o] } = await call("research/runs", research, token, 201);
  const { context, elements } = await openUi(app, token);
  await context.page(1, o.id);
  assert.match(elements.main.innerHTML, /id="plan"/);
  assert.doesNotMatch(elements.main.innerHTML, /id="feeds"|id="feedsSheet"|Use public web sources/);
});

test("a delayed Opportunities load does not overwrite Settings", async () => {
  const { app, call, setup } = fixture();
  const token = await setup();
  const { opportunities: [o] } = await call("research/runs", research, token, 201);
  await call("worksheets", { opportunity_id: o.id }, token, 201);
  const { context, elements, base } = await openUi(app, token);
  let release;
  let blocked;
  const gate = new Promise((resolve) => { release = resolve; });
  const waiting = new Promise((resolve) => { blocked = resolve; });
  let hold = false;
  context.fetch = (path, options) => {
    const method = options?.method ?? "GET";
    const next = app.fetch(new Request(base + path, {
      ...options, headers: { ...options?.headers, Authorization: "Bearer " + token },
    }));
    if (hold && String(path) === "/api/opportunities" && method === "GET") {
      blocked();
      return gate.then(() => next);
    }
    return next;
  };
  hold = true;
  const pending = context.page(1);
  await waiting;
  hold = false;
  await context.page(2);
  release();
  await pending;
  assert.match(elements.main.innerHTML, /id="settings"/);
  assert.doesNotMatch(elements.main.innerHTML, /id="cards"/);
});

test("draft and stress answers keep Blasto citation arrays without host fallbacks", async () => {
  const { call, setup } = fixture();
  const token = await setup();
  const empty = await call("research/runs", research, token, 201);
  assert.deepEqual(empty.opportunities[0].citations, []);
  const emptyStress = await call("opportunities/" + empty.opportunities[0].id + "/stress-test", {}, token);
  assert.deepEqual(emptyStress.opportunity.stress_test.citations, []);
  await call("settings", {
    external_sources_enabled: true,
    external_sources: { ...off, hacker_news: true },
  }, token, 200, "PATCH");
  const fetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (hostOf(url) === "hn.algolia.com") return Response.json(hnHit);
    return fetch(url);
  };
  let live;
  try {
    live = await call("research/runs", research, token, 201);
  } finally {
    globalThis.fetch = fetch;
  }
  assert.equal(live.opportunities[0].citations.length, 1);
  assert.equal(live.opportunities[0].citations[0].title, "Clinic referrals stall");
  const stressed = await call("opportunities/" + live.opportunities[0].id + "/stress-test", {}, token);
  assert.equal(stressed.opportunity.stress_test.citations.length, 1);
  assert.equal(stressed.opportunity.stress_test.citations[0].url, "https://news.ycombinator.com/item?id=11");
});

function manyHits(source, count) {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    if (source === "hacker_news") {
      return {
        title: "HN " + n,
        url: "https://news.ycombinator.com/item?id=" + (100 + n),
        author: "ada",
        created_at: "2026-01-02T00:00:00.000Z",
        points: 40 + n,
        objectID: String(100 + n),
        story_text: "Dispatchers retype referral packets.",
      };
    }
    if (source === "reddit") {
      return {
        data: {
          title: "Reddit " + n,
          selftext: "We still fax packets.",
          author: "clinicops",
          created_utc: 1767312000 + n,
          permalink: "/r/healthIT/comments/abc" + n + "/referral/",
          score: 10 + n,
        },
      };
    }
    if (source === "github") {
      return {
        title: "GitHub " + n,
        body: "Intake drops required payer data.",
        html_url: "https://github.com/example/clinic/issues/" + n,
        created_at: "2026-01-03T00:00:00.000Z",
        comments: n,
        user: { login: "sam" },
      };
    }
    return {
      "im:rating": { label: "2" },
      title: { label: "Store " + n },
      content: { label: "Packets vanish after intake." },
      author: { name: { label: "nursejo" } },
      updated: { label: "2026-01-04T00:00:00.000Z" },
      link: { attributes: { href: "https://itunes.apple.com/us/review?id=12345&n=" + n } },
      id: { label: "https://itunes.apple.com/us/review?id=12345&n=" + n },
    };
  });
}

function citeBatch(source, count) {
  return {
    items: Array.from({ length: count }, (_, i) => ({
      source,
      title: source + " " + (i + 1),
      snippet: "Public evidence",
      author: "ada",
      timestamp: "2026-01-02T00:00:00.000Z",
      url: "https://example.com/" + source + "/" + (i + 1),
      score: i + 1,
    })),
    note: null,
  };
}

test("collect keeps a citation from every enabled source when the budget is full", async (t) => {
  const collected = ask("feeds.collect", {
    batches: [
      citeBatch("hacker_news", 8),
      citeBatch("reddit", 8),
      citeBatch("github", 8),
      citeBatch("app_store", 8),
    ],
  }, object({ items: list(citationShape), notes: list(object({
    source: oneOf("hacker_news", "reddit", "github", "app_store"),
    kind: oneOf("timeout", "limited", "tooLarge", "failed", "empty"),
    text: object({ $t: str }),
  })) }));
  assert.equal(collected.items.length, 24);
  assert.deepEqual([...new Set(collected.items.map((item) => item.source))].sort(), [
    "app_store", "github", "hacker_news", "reddit",
  ]);
  for (const source of ["hacker_news", "reddit", "github", "app_store"]) {
    assert.equal(collected.items.filter((item) => item.source === source).length, 6);
  }
  const leftover = ask("feeds.collect", {
    batches: [
      citeBatch("hacker_news", 8),
      citeBatch("reddit", 8),
      citeBatch("github", 8),
      citeBatch("app_store", 1),
    ],
  }, object({ items: list(citationShape), notes: list(object({
    source: oneOf("hacker_news", "reddit", "github", "app_store"),
    kind: oneOf("timeout", "limited", "tooLarge", "failed", "empty"),
    text: object({ $t: str }),
  })) }));
  assert.equal(leftover.items.length, 24);
  assert.equal(leftover.items.filter((item) => item.source === "app_store").length, 1);

  const { call, setup } = fixture();
  const token = await setup();
  await call("settings", {
    external_sources_enabled: true,
    external_sources: { hacker_news: true, reddit: true, github: true, app_store: true },
  }, token, 200, "PATCH");
  t.mock.method(globalThis, "fetch", async (url) => {
    const href = String(url);
    const host = hostOf(href);
    if (host === "hn.algolia.com") return Response.json({ hits: manyHits("hacker_news", 8) });
    if (host === "www.reddit.com") return Response.json({ data: { children: manyHits("reddit", 8) } });
    if (host === "api.github.com") return Response.json({ items: manyHits("github", 8) });
    if (host === "itunes.apple.com" && href.includes("/search")) return Response.json(storeSearch);
    if (host === "itunes.apple.com") return Response.json({ feed: { entry: manyHits("app_store", 8) } });
    throw new Error("unexpected fetch " + href);
  });
  const { run } = await call("research/runs", research, token, 201);
  assert.equal(run.citations.length, 24);
  assert.deepEqual([...new Set(run.citations.map((item) => item.source))].sort(), [
    "app_store", "github", "hacker_news", "reddit",
  ]);
});

test("language change restores dirty settings and worksheet forms", async () => {
  const { app, call, setup } = fixture();
  const token = await setup();
  const { opportunities: [o] } = await call("research/runs", research, token, 201);
  const { context, elements } = await openUi(app, token);
  await context.page(2);
  const forms = {
    "#settings": { id: "settings" },
    "#plan": { id: "plan" },
  };
  const lookup = context.document.querySelector;
  context.document.querySelector = (key) => {
    const html = elements.main?.innerHTML || "";
    if (forms[key]) return html.includes('id="' + forms[key].id + '"') ? forms[key] : null;
    if (String(key).includes(",")) {
      for (const part of String(key).split(",")) {
        const found = context.document.querySelector(part.trim());
        if (found) return found;
      }
      return null;
    }
    return lookup(key);
  };
  let unsaved = true;
  const marked = [];
  context.BlastoUI.hasUnsavedChanges = () => unsaved;
  context.BlastoUI.setFormDirty = (form, state) => {
    marked.push({ id: form?.id, state });
    unsaved = state === true || state === "dirty" || state === "saving" || state === "error";
  };
  context.confirm = () => false;
  await elements["#language"].onchange({ target: { value: "es" } });
  assert.equal(marked.some((item) => item.id === "settings" && item.state === true), true);
  assert.equal(unsaved, true);
  await context.document.onclick({
    target: { closest: () => ({ dataset: { action: "tab", key: "1" }, disabled: false }) },
  });
  assert.match(elements.main.innerHTML, /id="settings"/);
  await context.page(1, o.id);
  assert.match(elements.main.innerHTML, /id="plan"/);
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

import test from "node:test";
import assert from "node:assert/strict";
import { KV, runPage } from "./adapter.js";
const { PulseApp } = await import("../src/app.ts");
const { pageFiles } = await import("../src/ui.ts");
const { translate } = await import("../src/i18n/catalog.ts");
globalThis.fetch = async () => new Response("{}", { status: 404 });

const base = "https://pulse.example.org";
const owner = { email: "owner@example.org", password: "correct horse" };
const research = { industry: "Healthcare", persona: "Clinic manager", workflow: "Referrals" };
const year = "public, max-age=31536000, immutable";

async function fixture() {
  const app = new PulseApp(new KV(), { BOTS_URL: "https://bots.test", BLASTO_SETUP_CODE: "TEST", BLASTO_INVITE_CODES: "TEST" });
  const get = (path, headers = {}) => app.fetch(new Request(base + path, { headers }));
  const call = async (path, { token, data, method = data ? "POST" : "GET" } = {}, status = 200) => {
    const response = await app.fetch(new Request(base + "/api/" + path, {
      method, headers: token ? { Authorization: "Bearer " + token } : {}, body: data && JSON.stringify(data),
    }));
    assert.equal(response.status, status, path);
    return response.json();
  };
  const { token } = await call("auth/setup", { data: { ...owner, invite_code: "TEST" } });
  return { app, get, call, token };
}

/** Opens the real page script. hold(path) may return a promise that delays the answer. */
async function open(app, token, hold = () => {}) {
  const html = await (await app.fetch(new Request(base, { headers: { Cookie: "pulse=" + token } }))).text();
  const elements = {}, requests = [];
  const context = {
    window: { addEventListener() {} },
    sessionStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    document: {
      getElementById() { return null; },
      querySelector: key => (elements[key] ??= { value: "", innerHTML: "" }),
      documentElement: { classList: { toggle() {} } },
    },
    location: { hash: "" }, localStorage: {}, scrollTo() {},
    navigator: { languages: ["en"], language: "en" },
    async fetch(path, options) {
      requests.push((options.method ?? "GET") + " " + path);
      const answer = await app.fetch(new Request(base + path, {
        ...options, headers: { ...options.headers, Authorization: "Bearer " + token },
      }));
      await hold(path);
      return answer;
    },
  };
  await runPage(html, context);
  const main = () => elements.main.innerHTML;
  return { context, elements, requests, main };
}
function gate() {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  return { wait, release };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test("page files are kept only under the hash of their current content", async () => {
  const { get } = await fixture();
  const html = await (await get("/")).text();
  const links = [...html.matchAll(/(?:src|href)="(\/assets\/([\w.]+)\?v=(\w+))"/g)];
  const styles = pageFiles["app.css"];
  // The styles name each font the same way, relative to themselves.
  links.push(...[...styles.matchAll(/url\("(fonts\/[\w-]+\.woff2)\?v=(\w+)"\)/g)].map(([link, name, hash]) => [link, `/assets/${name}?v=${hash}`, name, hash]));
  assert.deepEqual(links.map(link => link[2]).sort(), Object.keys(pageFiles).sort());
  for (const [, link, name, hash] of links) {
    const file = await get(link);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("Cache-Control"), year);
    assert.equal(file.headers.get("X-Content-Type-Options"), "nosniff");
    assert.match(file.headers.get("Content-Type"), name.endsWith(".css") ? /^text\/css/ : name.endsWith(".woff2") ? /^font\/woff2$/ : /^text\/javascript/);
    assert.equal(file.headers.get("ETag"), `"${hash}"`);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), Buffer.from(pageFiles[name]));
    // An old or missing version must not pin the current content to the wrong address.
    for (const path of ["/assets/" + name, "/assets/" + name + "?v=old", "/assets/" + name + "?v="]) {
      const short = await get(path);
      assert.equal(short.headers.get("Cache-Control"), "public, max-age=300", path);
    }
    for (const seen of [`"${hash}"`, `W/"${hash}"`, `"x", "${hash}"`]) {
      const same = await get("/assets/" + name, { "If-None-Match": seen });
      assert.equal(same.status, 304);
      assert.equal(await same.text(), "");
    }
    assert.equal((await get(link, { "If-None-Match": '"old"' })).status, 200);
    assert.equal((await get(link, { "If-None-Match": ",".repeat(5000) })).status, 200);
  }
  for (const path of ["/assets/", "/assets/en.json", "/assets/geist.woff2", "/assets/fonts/other.woff2", "/assets/app.js/x", "/assets/__proto__", "/assets/constructor"]) {
    const missing = await get(path);
    assert.equal(missing.status, 404, path);
    assert.equal(missing.headers.get("Cache-Control"), "no-store");
  }
});

test("nothing about an account can be stored", async () => {
  const { get, call, token } = await fixture();
  const { opportunities: [o] } = await call("research/runs", { token, data: research }, 201);
  const guest = await get("/"), signed = await get("/", { Cookie: "pulse=" + token });
  assert.notEqual(await guest.clone().text(), await signed.clone().text());
  for (const page of [guest, signed]) {
    assert.equal(page.headers.get("Cache-Control"), "private, no-store");
    // The page skips the check with Core, so it holds nothing from the workspace.
    const html = await page.clone().text();
    for (const secret of [owner.email, token, o.id]) assert.ok(!html.includes(secret), secret);
  }
  for (const path of ["bootstrap", "auth/me", "auth/session", "app-switcher", "capabilities", "research/runs", "opportunities", "opportunities/" + o.id, "settings"])
    for (const headers of [{}, { Authorization: "Bearer " + token }]) {
      const response = await get("/api/" + path + "?v=1", headers);
      assert.equal(response.headers.get("Cache-Control"), "no-store", path);
    }
  // Files are the same bytes for a guest and for a signed-in visitor, and articles stay behind sign-in.
  const link = /src="(\/assets\/app\.js[^"]+)"/.exec(await signed.text())[1];
  const file = await (await get(link, { Cookie: "pulse=" + token })).text();
  assert.equal(file, await (await get(link)).text());
  for (const secret of [owner.email, token, o.id, research.workflow + '"', '"doc.']) assert.ok(!file.includes(secret), secret);
});

test("bootstrap answers like the separate requests and needs the same sign-in", async () => {
  const { call, token } = await fixture();
  await call("research/runs", { token, data: research }, 201);
  const start = await call("bootstrap", { token });
  const [me, { switcher }, { runs, prefill }] = await Promise.all(
    ["auth/me", "app-switcher", "research/runs"].map(path => call(path, { token })));
  assert.deepEqual(start, { ...me, switcher, runs, prefill });
  assert.equal(start.runs.length, 1);
  const { token: second } = await call("auth/register", { data: { ...owner, email: "other@example.org", invite_code: "TEST" } });
  assert.deepEqual((await call("bootstrap", { token: second })).runs, []);
  assert.deepEqual(await call("bootstrap", {}, 401), await call("auth/me", {}, 401));
  await call("bootstrap", { token: "wrong" }, 401);
  await call("bootstrap", { token, data: {} }, 404);
  const empty = new PulseApp(new KV(), {});
  const setup = await empty.fetch(new Request(base + "/api/bootstrap"));
  assert.equal(setup.status, 401);
  assert.equal((await setup.json()).setup_required, true);
});

test("the first view needs one account request, and settings load side by side", async () => {
  const { app, call, token } = await fixture();
  await call("research/runs", { token, data: research }, 201);
  const page = await open(app, token);
  assert.deepEqual(page.requests, ["GET /api/bootstrap", "GET /api/profile/theme"]);
  assert.match(page.main(), /id="run"/);
  assert.match(page.main(), /data-action="review"/);
  page.requests.length = 0;
  const pending = page.context.page(2);
  assert.deepEqual(page.requests, ["GET /api/opportunities", "GET /api/settings"]);
  await pending;
  assert.match(page.main(), /id="settings"/);
});

test("views opened before appear at once, refresh and never outlive the session", async () => {
  const { app, call, token } = await fixture();
  const { run, opportunities: [o] } = await call("research/runs", { token, data: research }, 201);
  let held;
  const page = await open(app, token, () => held?.wait);
  const { context, elements } = page;
  await context.page(1);

  // Discover draws its form without waiting, then only the list of runs changes.
  await call("research/runs", { token, data: { ...research, workflow: "Second workflow" } }, 201);
  held = gate();
  let pending = context.page(0);
  assert.match(page.main(), /id="run"/);
  assert.match(page.main(), new RegExp(run.id));
  elements.main.innerHTML += "TYPED";
  held.release();
  await pending;
  assert.match(page.main(), /TYPED/);
  assert.match(elements["#recentRuns"].innerHTML, /Second workflow/);

  // The list keeps its filters when a newer answer changes it.
  held = gate();
  pending = context.page(1);
  assert.match(page.main(), /id="cards"/);
  elements["[name=search]"].value = "no such idea";
  held.release();
  await pending;
  assert.match(page.main(), /Second workflow/);
  assert.equal(elements["[name=search]"].value, "no such idea");
  assert.ok(elements["#cards"].innerHTML.includes(translate("en", "noMatches")));
  elements["[name=search]"].value = "";

  // The worksheet list appears from memory while the current answer loads.
  await context.click({ action: "worksheet", key: o.id });
  assert.match(page.main(), /id="plan"/);
  held = gate();
  pending = context.page(4);
  assert.match(page.main(), /data-action="openWorksheet"/);
  held.release();
  await pending;

  // A late answer must not draw over the sign-in card or refill the memory.
  held = gate();
  pending = context.page(1);
  context.auth("login");
  held.release();
  await pending;
  await settle();
  assert.match(page.main(), /id="auth"/);
  assert.doesNotMatch(page.main(), /id="cards"/);
  held = gate();
  const second = context.signedIn({ id: "second", email: "second@example.org", role: "member", workspace_id: "w" });
  assert.doesNotMatch(page.main(), new RegExp(run.id));
  assert.ok(page.main().includes(translate("en", "loading")));
  held.release();
  // The session still belongs to the first account, so its research never reaches the second one.
  await assert.rejects(second, { message: translate("en", "Sign in required") });
  assert.match(page.main(), /id="auth"/);
  assert.doesNotMatch(page.main(), new RegExp(run.id));
});

test("a stress test that ends during a refresh is not replaced by the older list", async () => {
  const { app, call, token } = await fixture();
  const { opportunities: [o] } = await call("research/runs", { token, data: research }, 201);
  let held;
  const page = await open(app, token, path => path === "/api/opportunities" ? held?.wait : undefined);
  await page.context.page(1);
  held = gate();
  const pending = page.context.page(1);
  await settle();
  await page.context.click({ action: "stress", key: o.id });
  assert.match(page.elements["#cards"].innerHTML, /Days 1/);
  held.release();
  await pending;
  assert.match(page.elements["#cards"].innerHTML, /Days 1/);
});

test("a start that fails says why, and signing out stays quiet", async () => {
  const { app, token } = await fixture();
  const start = async answer => {
    const real = app.fetch.bind(app);
    const page = await open({ fetch: req => new URL(req.url).pathname === "/api/bootstrap" ? answer() : real(req) }, token);
    return page;
  };
  const outage = await start(() => Response.json({ error: "Outage text" }, { status: 503 }));
  assert.match(outage.elements["#loginAlert"].innerHTML, /Outage text/);
  const guest = await start(() => Response.json({ error: "Sign in required" }, { status: 401 }));
  assert.match(guest.main(), /id="auth" data-mode="login"/);
  assert.ok(!guest.elements["#loginAlert"].innerHTML);
});

test("worksheets have their own page in the menu", async () => {
  const { app, call, token } = await fixture();
  const { opportunities: [o, second] } = await call("research/runs", { token, data: research }, 201);
  const page = await open(app, token), { context, elements } = page;
  assert.match(elements.nav.innerHTML, /data-key="1".*data-key="4".*data-key="2"/);
  await context.page(4);
  assert.ok(page.main().includes(translate("en", "open")));

  // Adding a worksheet opens it there, without the full opportunity above it.
  await context.page(1);
  assert.ok(!page.requests.includes("POST /api/worksheets"));
  await context.click({ action: "worksheet", key: o.id });
  const { worksheets: [w] } = await call("worksheets", { token });
  assert.equal(w.opportunity_id, o.id);
  assert.match(elements.nav.innerHTML, /data-key="4" aria-current="page"/);
  assert.equal(elements["#pageTitle"].textContent, translate("en", "worksheets"));
  assert.match(page.main(), new RegExp('<form id="plan" data-key="' + w.id));
  assert.doesNotMatch(page.main(), /<details class="card" open|data-action="worksheet"/);

  // The same project keeps one worksheet, and the list opens each of them.
  await context.page(1);
  await context.click({ action: "worksheet", key: o.id });
  await context.page(1);
  await context.click({ action: "worksheet", key: second.id });
  assert.equal((await call("worksheets", { token })).worksheets.length, 2);
  await context.page(4);
  assert.equal(page.main().match(/data-action="openWorksheet"/g).length, 2);
  await context.click({ action: "openWorksheet", key: w.id });
  assert.match(page.main(), new RegExp('<form id="plan" data-key="' + w.id));

  // Leaving while a worksheet opens keeps the newer view.
  await context.page(1);
  const pending = context.click({ action: "worksheet", key: o.id });
  await context.page(0);
  await pending;
  assert.match(page.main(), /id="run"/);
});

test("only the owner can delete a project, after a confirmation", async () => {
  const { app, call, token } = await fixture();
  const { opportunities: [o, other] } = await call("research/runs", { token, data: research }, 201);
  await call("worksheets", { token, data: { opportunity_id: o.id } }, 201);
  const { token: guest } = await call("auth/register", { data: { ...owner, email: "editor@example.org", invite_code: "TEST" } });
  await call("projects/" + o.id + "/shares", { token, data: { email: "editor@example.org", role: "editor" } });
  const shared = await open(app, guest);
  await shared.context.page(1);
  assert.match(shared.elements["#cards"].innerHTML, new RegExp(o.id));
  assert.doesNotMatch(shared.elements["#cards"].innerHTML, /data-action="delete"/);

  const page = await open(app, token), { context, elements } = page;
  const press = key => context.document.onclick({ target: { closest: () => ({ dataset: { action: "delete", key }, isConnected: true }) } });
  // The kit draws the button states, which need a real DOM.
  context.BlastoUI.runAction = (button, task) => task();
  const asked = [];
  let agree = false;
  context.BlastoUI.confirmDialog = async (message, { danger, confirmLabel }) => { asked.push([message, danger, confirmLabel]); return agree; };
  await context.page(1);
  await press(o.id);
  assert.deepEqual(asked, [[translate("en", "deleteProjectConfirm", { title: o.title }), true, translate("en", "deleteProject")]]);
  assert.ok(!page.requests.some(request => request.startsWith("DELETE")));

  agree = true;
  await press(o.id);
  assert.ok(page.requests.includes("DELETE /api/opportunities/" + o.id));
  assert.doesNotMatch(elements["#cards"].innerHTML, new RegExp(o.id));
  assert.match(elements["#cards"].innerHTML, new RegExp(other.id));
  assert.equal(context.toasts.at(-1).message, translate("en", "projectDeleted"));
  await call("opportunities/" + o.id, { token }, 404);
  assert.deepEqual((await call("worksheets", { token })).worksheets, []);
  assert.ok(!(await call("opportunities", { token: guest })).opportunities.length);

  // Deleting from an open worksheet returns to the worksheet list.
  await context.click({ action: "worksheet", key: other.id });
  assert.match(page.main(), /id="plan"/);
  await press(other.id);
  assert.doesNotMatch(page.main(), /id="plan"/);
  assert.ok(page.main().includes(translate("en", "open")));
  assert.ok(!(await call("opportunities", { token })).opportunities.some(item => item.id === other.id));
});

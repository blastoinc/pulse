import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { browser, options } from "./browser.js";
import { KV } from "./adapter.js";
const { PulseApp } = await import("../src/app.ts");
const { billing } = await import("../src/ui.ts");
const { catalogs } = await import("../src/i18n/catalog.ts");

const names = ["Command Center", "Blasto Core", "Blasto Vibe", "Blasto Pulse", "Blasto Bots", "Blasto Admin"];
const ids = ["command-center", "core", "vibe", "pulse", "bots", "admin"];
const links = domain => ["command", "core", "vibe", "pulse", "bots", "admin"].map(name => "https://" + name + "." + domain);

const rows = selector => `[...document.querySelectorAll('${selector} .blasto-app-item')].map(row => ({
  id: row.dataset.blastoApp, name: row.querySelector(".blasto-app-item-name").textContent,
  desc: row.querySelector(".blasto-app-item-desc").textContent, url: row.getAttribute("href"),
  current: row.getAttribute("aria-current") === "page" && !!row.querySelector(".blasto-app-check") }))`;
const expected = (domain, lang) => links(domain).map((url, i) => ({
  id: ids[i], name: names[i], desc: catalogs[lang]["switcher_desc_" + ids[i].replace("-", "_")], url, current: ids[i] === "pulse",
}));
// The visible header controls from left to right.
const header = `[...document.querySelectorAll("header.blasto-topbar button, header.blasto-topbar a, header.blasto-topbar select, #pageTitle")]
  .filter(node => node.offsetParent && node.offsetWidth && !node.closest("[role=menu]"))
  .sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)
  .map(node => node.id || (node.matches("[data-blasto-app-switcher]") ? "switcher" : "brand"))`;
const other = () => new Response("<title>arrived</title>", { headers: { "Content-Type": "text/html" } });

describe("switcher in Chrome", { concurrency: 2 }, () => {

test("signed-out header and app lists on both environments, languages and themes", options, async t => {
  const app = new PulseApp(new KV(), { BLASTO_INVITE_CODES: "TEST" });
  const page = await browser(t, req => new URL(req.url).hostname.startsWith("pulse.") ? app.fetch(req) : other());
  for (const domain of ["blasto.dev", "dev.blasto.dev"]) {
    await page.size(1280, false);
    await page.open("https://pulse." + domain + "/", "document.querySelector('.blasto-signin-card')");
    for (const lang of ["en", "es"]) for (const theme of ["light", "dark"]) {
      const label = [domain, lang, theme].join(" ");
      await page.size(1280, false);
      await page.run(`BlastoUI.setPreference("${theme}", { notify: false }); $("#language").onchange({ target: { value: "${lang}" } })`);
      assert.deepEqual(await page.run(header), ["switcher", "brand", "language", "theme"], label);
      const box = await page.run(`(() => { const h = document.querySelector("header").getBoundingClientRect(),
        b = document.querySelector("[data-blasto-app-switcher]").getBoundingClientRect();
        return { header: Math.round(h.height), left: b.left, size: Math.min(b.width, b.height) }; })()`);
      assert.deepEqual(box, { header: 56, left: 12, size: 44 }, label);
      assert.equal(await page.run(`document.querySelector("[data-blasto-app-switcher]").getAttribute("aria-label")`),
        catalogs[lang].switcher_aria_label);
      await page.run(`document.querySelector("[data-blasto-app-switcher]").click()`);
      assert.deepEqual(await page.run(rows("[role=menu]")), expected(domain, lang), label);
      assert.equal(await page.run(`document.querySelector("[role=menu]").offsetWidth`), 280);
      await page.key("Escape");
      assert.ok(await page.run(`document.querySelector("[role=menu]").hidden &&
        document.activeElement.matches("[data-blasto-app-switcher]")`), label);

      await page.size(375, true);
      assert.deepEqual(await page.run(header), ["menu", "brand"], label);
      await page.run(`document.querySelector("#menu").click()`);
      assert.deepEqual(await page.run(rows("#navSheet")), expected(domain, lang), label);
      await page.run("BlastoUI.closeNavSheet()");
    }
  }
});

test("a managed sign-in stays within its workspace on desktop and mobile", options, async t => {
  const app = new PulseApp(new KV(), { BLASTO_INVITE_CODES: "TEST" });
  const origin = "https://studio.pulse.blasto.dev";
  const page = await browser(t, req => new URL(req.url).origin === origin ? app.fetch(req) : other());
  await page.size(1280, false);
  await page.open(origin + "/", "document.querySelector('.blasto-signin-card')");
  for (const lang of ["en", "es"]) for (const theme of ["light", "dark"]) {
    const local = expected("blasto.dev", lang).filter(a => ["pulse", "core"].includes(a.id))
      .map(a => ({ ...a, url: a.url.replace("https://", "https://studio.") }));
    await page.size(1280, false);
    await page.run(`BlastoUI.setPreference("${theme}", { notify: false }); $("#language").onchange({ target: { value: "${lang}" } })`);
    await page.run('document.querySelector("[data-blasto-app-switcher]").click()');
    assert.deepEqual(await page.run(rows("[role=menu]")), local);
    await page.key("Escape");
    await page.size(375, true);
    await page.run('document.querySelector("#menu").click()');
    assert.deepEqual(await page.run(rows("#navSheet")), local);
    await page.run("BlastoUI.closeNavSheet()");
  }
});

test("tapping an app in the mobile menu opens it, and the header fits small phones", options, async t => {
  const db = new KV();
  const app = new PulseApp(db, { BLASTO_INVITE_CODES: "TEST" });
  const origin = "https://pulse.dev.blasto.dev";
  const setup = await app.fetch(new Request(origin + "/api/auth/setup", {
    method: "POST", body: JSON.stringify({ email: "owner@example.org", password: "correct horse", invite_code: "TEST" }),
  }));
  const { token } = await setup.json();
  const page = await browser(t, req => req.url.startsWith(origin) ? app.fetch(req) : other());
  await page.send("Network.setCookie", { name: "pulse", value: token, url: origin, httpOnly: true, secure: true });
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  for (const width of [320, 375, 430]) {
    await page.size(width, true);
    await page.open(origin + "/", "document.querySelector('#run')");
    for (const lang of ["en", "es"]) {
      await page.run(`$("#language").onchange({ target: { value: "${lang}" } })`);
      await page.until(`document.documentElement.lang === "${lang}" && document.querySelector("#run")`);
      assert.deepEqual(await page.run(header), ["menu", "brand", "pageTitle", "logout"], width + " " + lang);
      assert.equal(await page.run(`document.querySelector("header").scrollWidth <= innerWidth &&
        document.querySelector("#logout").getBoundingClientRect().right <= innerWidth - 12`), true, width + " " + lang);
      assert.equal(await page.run("document.querySelector('header').offsetHeight"), 56);
    }
  }
  for (const [i, url] of links("dev.blasto.dev").entries()) {
    if (ids[i] === "pulse") continue;
    await page.open(origin + "/", "document.querySelector('#run')");
    await page.tap("#menu");
    await page.until("!document.querySelector('#navSheet').hidden");
    await page.tap(`#navSheet [data-blasto-app="${ids[i]}"]`);
    await page.until(`location.href === "${url}/" && document.title === "arrived"`);
  }
});

test("quick jump filters by name or description, opens an app and restores focus", options, async t => {
  const app = new PulseApp(new KV(), { BLASTO_INVITE_CODES: "TEST" });
  const page = await browser(t, req => new URL(req.url).hostname.startsWith("pulse.") ? app.fetch(req) : other());
  await page.size(1280, false);
  await page.open("https://pulse.blasto.dev/", "document.querySelector('.blasto-signin-card')");
  const found = `[...document.querySelectorAll("#quickJump .blasto-app-item-name")].map(node => node.textContent)`;
  await page.run(`document.querySelector("#theme").focus()`);
  await page.key("k", 2);
  assert.deepEqual(await page.run(found), names);
  assert.ok(await page.run(`document.querySelector("#quickJump").open && document.activeElement.matches("#quickJump input")`));
  await page.send("Input.insertText", { text: "none of these" });
  assert.deepEqual(await page.run(found), []);
  assert.equal(await page.run(`document.querySelector("#quickJump .empty").textContent`), catalogs.en.switcher_no_results);
  await page.key("Escape");
  await page.until(`!document.querySelector("#quickJump").open && document.activeElement.id === "theme"`);
  await page.key("k", 2);
  await page.send("Input.insertText", { text: "BILLING" });
  assert.deepEqual(await page.run(found), ["Blasto Admin"]);
  await page.key("Enter");
  await page.until(`location.href === "https://admin.blasto.dev/"`);
});

test("the license page shares the header, menu and app list under its nonce policy", options, async t => {
  const nonce = "fixture";
  const page = await browser(t, req => new URL(req.url).pathname.endsWith(".svg") ? other() : new Response(
    billing("en", "https://admin.blasto.dev/billing", nonce, undefined, true, { entitled_apps: [] }), { headers: {
      "Content-Type": "text/html",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'`,
    } }));
  await page.size(1280, false);
  await page.open("https://pulse.dev.blasto.dev/", "document.querySelector('[role=menu]')");
  assert.deepEqual(await page.run(header), ["switcher", "brand", "logout"]);
  assert.equal(await page.run("document.querySelector('header').offsetHeight"), 56);
  assert.deepEqual(await page.run(rows("[role=menu]")), expected("dev.blasto.dev", "en"));
  await page.run(`localStorage.locale = "es"`);
  await page.size(375, true);
  await page.open("https://pulse.dev.blasto.dev/?es", "document.documentElement.lang === 'es'");
  assert.deepEqual(await page.run(header), ["menu", "brand", "logout"]);
  await page.run(`document.querySelector("#menu").click()`);
  assert.deepEqual(await page.run(rows("#navSheet")), expected("dev.blasto.dev", "es"));
  assert.equal(await page.run(`document.querySelector("[data-text='billing.renew']").textContent`), catalogs.es["billing.renew"]);
});

});

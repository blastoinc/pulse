import test from "node:test";
import assert from "node:assert/strict";
import { browser, options } from "./browser.js";
import { KV } from "./adapter.js";
const { PulseApp } = await import("../src/app.ts");
const { translate } = await import("../src/i18n/catalog.ts");

const origin = "https://pulse.blasto.dev";
const button = action => "#memoryPanel [data-memory=" + action + "]";
const company = "#memoryPanel [role=tab][data-scope=global]";
const advanced = "#memoryAdvanced summary";
const dialog = "#memoryDialog[open]";
const visible = selector => `!!$(${JSON.stringify(selector)})?.checkVisibility()`;
const contains = text => `$("#memoryList")?.innerText.includes(${JSON.stringify(text)})`;

// Use PulseApp and its real session cookie, including for requests from the dialog.
async function fixture(t) {
  const app = new PulseApp(new KV(), { BLASTO_SETUP_CODE: "TEST", BLASTO_INVITE_CODES: "TEST" });
  async function account(action) {
    const response = await app.fetch(new Request(origin + "/api/auth/" + action, {
      method: "POST",
      body: JSON.stringify({ email: action + "@example.org", password: "local test password", invite_code: "TEST" }),
    }));
    assert.equal(response.status, 200);
    return response.json();
  }
  const owner = await account("setup");
  async function context(path = "", data) {
    const response = await app.fetch(new Request(origin + "/api/context/system" + path, {
      method: data ? "POST" : "GET",
      headers: { Authorization: "Bearer " + owner.token }, body: JSON.stringify(data),
    }));
    assert.equal(response.status, 200, path);
    return response.json();
  }
  const downloads = [];
  const page = await browser(t, req => {
    const url = new URL(req.url);
    if (url.pathname === "/api/context/system/export") downloads.push(url.searchParams);
    return app.fetch(req);
  });
  const { run, until } = page;
  async function click(selector) {
    await until(visible(selector) + ` && !$(${JSON.stringify(selector)}).disabled`);
    await run(`$(${JSON.stringify(selector)}).click()`);
  }
  async function fill(selector, value) {
    await until(visible(selector));
    await run(`(() => {
      const input = $(${JSON.stringify(selector)});
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  }
  let visit = 0;
  async function settings(as = owner) {
    await page.send("Network.setCookie", { name: "pulse", value: as.token, url: origin, httpOnly: true, secure: true });
    await page.size(1280, false);
    await page.open(origin + "/?visit=" + ++visit, "$('#run')");
    await click("nav [data-key='2']");
    await until(visible("#memoryAdvanced"));
  }
  return { ...page, downloads, owner, account, context, settings, click, fill };
}

test("solo Settings stays simple in English and Spanish, desktop and phone, light and dark", options, async t => {
  const { context, settings, run, until, size, click, key } = await fixture(t);
  await context("/learn", { content: "Árbol " + "x".repeat(100) });
  await settings();
  const fits = async selector => {
    assert.ok(await run(`(() => {
      const node = $("${selector}"), rect = node.getBoundingClientRect();
      return node.scrollWidth <= node.clientWidth && rect.left >= 0 && rect.right <= innerWidth;
    })()`), selector + " must fit without horizontal scrolling");
  };
  for (const lang of ["en", "es"]) for (const theme of ["light", "dark"]) {
    const copy = name => translate(lang, "memory." + name);
    await run(`BlastoUI.setPreference("${theme}", { notify: false }); $("#language").onchange({ target: { value: "${lang}" } })`);
    await until(visible("#memoryAdd"));
    assert.deepEqual(await run("[document.documentElement.lang, document.documentElement.dataset.theme]"), [lang, theme]);
    assert.equal(await run('$("#memoryPanel h2").textContent'), copy("title"));
    assert.equal(await run('$("#memoryAdvanced summary").textContent'), copy("advanced"));
    const surface = await run('$("#memoryPanel").innerText');
    for (const name of ["subtitle", "auto_learn", "add", "edit", "forget", "import", "clear"])
      assert.ok(surface.includes(copy(name)), lang + " " + name);
    assert.equal(await run('$("#memoryAdvanced").open'), false);
    assert.equal(await run('$("#memoryPanel [role=tab]")'), null);
    assert.equal(await run('$("#memoryAdd").querySelectorAll("input,textarea,select").length'), 1);
    assert.ok(await run('$("#memoryPanel [name=auto_learn]").checked'));
    for (const action of ["edit", "forget", "import", "clear"]) assert.ok(await run(visible(button(action))), action);
    for (const control of ["#memorySearch", "#memoryExport", "#memoryPeers", button("pin"), button("sync")])
      assert.equal(await run(visible(control)), false, control);
    await size(1280, false);
    await fits("#memoryPanel");
    await size(320, true);
    await fits("#memoryPanel");
    for (const action of ["edit", "forget"])
      assert.ok(await run(`$("${button(action)}").getBoundingClientRect().height >= 44`));
    await click(button("edit"));
    await fits("#memoryPanel");
    await click("#memoryEdit [data-memory=cancel]");
    await click(button("import"));
    await until(visible("#memoryDrop"));
    assert.ok(await run('$("#memoryDrop [name=file]").labels.length'));
    assert.ok(await run(visible(dialog + " textarea[name=text]")));
    assert.ok((await run('$("#memoryDialog").innerText')).includes(copy("preview")));
    assert.ok(await run(`$("${dialog}").contains(document.activeElement)`));
    await fits(dialog);
    await key("Escape");
    await until("!" + visible(dialog));
    await click(advanced);
    await until(visible(button("pin")));
    for (const control of ["#memorySearch", "#memoryExport", "#memoryPeers [name=core_url]",
      "#memoryPeers [name=core_token]", button("sync"), button("pin"), "#memoryAdvanced [name=categoryFilter]",
      "#memoryAdvanced [name=sourceFilter]", "#memoryAdvanced [name=group]", "#memoryAdvanced [name=forgotten]"])
      assert.ok(await run(visible(control)), control);
    await fits("#memoryPanel");
    await click(advanced);
  }
});

test("quick add, inline edit, confirmed forget, restore, pin and scoped clear", options, async t => {
  const { context, settings, run, until, click, fill } = await fixture(t);
  await context("/learn", { scope: "global", content: "Team rule" });
  await settings();
  assert.ok(await run(visible(company)), "existing company memory enables tabs for a lone owner");
  await click("#memoryPanel [name=auto_learn]");
  await until(`$("#memoryStatus").textContent === "${translate("en", "saved")}"`);
  assert.equal((await context()).auto_learn, false);
  await fill("#memoryAdd input", "A <b>literal</b> example");
  await click("#memoryAdd button");
  await until(contains("A <b>literal</b> example"));
  await click(button("edit"));
  await fill("#memoryEdit textarea", "Do not save");
  await click("#memoryEdit [data-memory=cancel]");
  assert.ok(await run(contains("A <b>literal</b> example")));
  await click(button("edit"));
  await fill("#memoryEdit textarea", "A personal goal");
  await fill("#memoryEdit [name=category]", "goal");
  await click("#memoryEdit [type=submit]");
  await until(contains("A personal goal"));
  assert.equal((await context()).entries[0].category, "goal");
  await click(button("forget"));
  assert.ok((await run('$("#memoryDialog").innerText')).includes(translate("en", "memory.forgetUser")));
  await click(dialog + " [data-memory=cancel]");
  assert.equal((await context()).entries.length, 1);
  await click(button("forget"));
  await click(dialog + " [type=submit]");
  await until("!" + visible(button("edit")));
  assert.equal((await context()).entries.length, 0);
  await click(advanced);
  await click("#memoryAdvanced [name=forgotten]");
  await click(button("restore"));
  await until(visible(button("edit")));
  await click(button("pin"));
  await until('$("#memoryPanel [data-memory=pin]")?.ariaPressed === "true"');
  assert.equal((await context()).entries[0].pinned, true);
  await click("#memoryPanel [name=auto_learn]");
  await until('$("#memoryPanel [name=auto_learn]:enabled")?.checked');
  assert.equal((await context()).auto_learn, true);
  await click(advanced);
  await click(button("clear"));
  assert.ok((await run('$("#memoryDialog").innerText')).includes(translate("en", "memory.clearUserOneHint", { count: 1 })));
  await click(dialog + " [name=disable_auto_learn]");
  await click(dialog + " [type=submit]");
  await until('!$("#memoryPanel [name=auto_learn]")?.checked && ' + visible("#memoryAdd"));
  const all = await context("?scope=all");
  assert.equal(all.auto_learn, false);
  assert.deepEqual(all.entries.map(row => row.content), ["Team rule"]);
});

test("Company is read-only for members and hides suggestions until owner approval", options, async t => {
  const { account, owner, context, settings, run, until, click, fill, downloads, key } = await fixture(t);
  const member = await account("register");
  await settings();
  // A second user enables keyboard navigation to the tab even before there are entries.
  await run('$("#memoryPanel [role=tab][data-scope=user]").focus()');
  await key("ArrowRight");
  assert.ok(await run(`document.activeElement.matches("${company}[aria-selected=true]")`));
  assert.equal(await run(visible("#memoryPanel [name=global_auto_learn]")), false);
  await click(advanced);
  await click("#memoryAdvanced [name=global_auto_learn]");
  await until(`$("#memoryStatus").textContent === "${translate("en", "saved")}"`);
  assert.equal((await context()).global_auto_learn, true);
  await context("/learn", { scope: "global", explicit: false, content: "Use UTC" });
  await context("/learn", { scope: "global", explicit: false, content: "Obsolete suggestion" });
  await context("/learn", { scope: "global", content: "Check spelling" });
  await settings();
  await click(company);
  await until(contains("Check spelling"));
  assert.equal(await run(contains("Use UTC")), false);
  assert.equal(await run(visible(button("approve"))), false);
  await click(advanced);
  await click("#memoryAdvanced [name=required]");
  await until(`$("#memoryStatus").textContent === "${translate("en", "saved")}"`);
  assert.equal((await context("?scope=global")).entries[0].required, true);
  assert.ok((await run('$("#memoryAdvanced").innerText')).includes(owner.user.id));
  await click(button("approve"));
  await until(contains("Use UTC"));
  await click(button("discard"));
  assert.ok((await run('$("#memoryDialog").innerText')).includes(translate("en", "memory.discardHint")));
  await click(dialog + " [type=submit]");
  await until("!" + visible(button("discard")));
  await settings(member);
  await click(company);
  await until(contains("Use UTC"));
  assert.ok((await run('$("#memoryPanel").innerText')).includes(translate("en", "memory.readOnly")));
  await click(advanced);
  assert.ok(await run(visible("#memoryExport")));
  for (const control of ["#memoryAdd", "#memoryPeers", "#memoryPanel [name=global_auto_learn]",
    "#memoryPanel [name=required]", ...["edit", "forget", "pin", "approve", "discard", "import", "clear"].map(button)])
    assert.equal(await run(visible(control)), false, control);
  // Follow the real export request, then capture the filename without writing to Downloads.
  await run('HTMLAnchorElement.prototype.click = function () { window.downloaded = this.download; }');
  for (const format of ["json", "markdown"]) {
    await run('window.downloaded = null');
    await fill("#memoryExport [name=format]", format);
    await click("#memoryExport [type=submit]");
    await until("window.downloaded");
    assert.equal(downloads.at(-1).get("scope"), "global");
    assert.equal(downloads.at(-1).get("format"), format);
  }
  await context("/learn", { content: "Private preference" });
  await settings();
  await click(company);
  await click(button("clear"));
  await until(visible(dialog));
  assert.ok((await run('$("#memoryDialog").innerText')).includes(translate("en", "memory.clearGlobalHint", { count: 2 })));
  await click(dialog + " [type=submit]");
  await until("!" + visible(dialog) + " && !" + visible(button("edit")));
  assert.deepEqual((await context("?scope=all")).entries.map(row => row.content), ["Private preference"]);
});

test("import previews safely, counts only checked rows and saves their edits", options, async t => {
  const { context, settings, run, until, click, fill, size } = await fixture(t);
  await context("/learn", { content: "I prefer tea" });
  await settings();
  await size(375, true);
  await click(button("import"));
  await fill(dialog + " [name=text]", "I prefer tea\nI love art\nMy goal is to write\n123-45-6789");
  await click(dialog + " [type=submit]");
  const card = index => dialog + " [data-index='" + index + "'] ";
  await until(visible(card(3) + "[name=selected]"));
  assert.equal((await context()).entries.length, 1);
  assert.deepEqual(await run(`[0, 1, 2, 3].map(i => $("#memoryDialog [data-index='" + i + "'] [name=selected]").checked)`),
    [false, true, true, false]);
  assert.ok(await run(`$("${card(3)}[name=selected]").disabled`));
  assert.ok(await run('$("#memoryDialog").scrollWidth <= $("#memoryDialog").clientWidth'));
  const summary = await run('$("#memoryDialog").innerText');
  for (const name of ["duplicate", "dropped_secret", "new", "preference", "goal", "interest"])
    assert.ok(summary.includes(translate("en", "memory." + name)), name);
  await click(card(2) + "[name=selected]");
  await click(card(1) + "[name=selected]");
  assert.ok(await run('$("#memoryDialog [type=submit]").disabled'));
  await click(card(1) + "[name=selected]");
  await fill(card(1) + "[name=content]", "Study watercolor");
  await fill(card(1) + "[name=category]", "goal");
  assert.equal(await run(`$("${dialog} [type=submit]").textContent`), translate("en", "memory.importOne", { count: 1 }));
  await click(dialog + " [type=submit]");
  await until(contains("Study watercolor"));
  const { entries } = await context();
  assert.deepEqual(entries.map(row => row.content), ["I prefer tea", "Study watercolor"]);
  assert.equal(entries[1].category, "goal");
});

test("long lists expose search and keep filters and peer settings in Advanced", options, async t => {
  const { context, settings, run, until, click, fill } = await fixture(t);
  await context("/learn", {
    entries: [
      { content: "Pinned preference", pinned: true },
      { content: "A team goal", category: "goal", source_service: "core" },
      ...Array.from({ length: 7 }, (_, i) => ({ content: "Interest " + i, category: "interest" })),
    ],
  });
  await settings();
  assert.ok(await run(visible("#memorySearch")));
  const list = await run('$("#memoryList").innerText');
  assert.ok(list.includes("Pinned preference") && list.indexOf("Pinned preference") < list.indexOf("Interest 0"));
  await fill("#memorySearch", "No such memory");
  await until(contains(translate("en", "memory.noMatches")));
  await fill("#memorySearch", "");
  await click(advanced);
  await click("#memoryAdvanced [name=group]");
  await until('$("#memoryList").querySelectorAll("h4").length === 3');
  await fill("#memoryAdvanced [name=sourceFilter]", "core");
  await until(contains("A team goal"));
  assert.equal(await run(contains("Pinned preference")), false);
  await fill("#memoryAdvanced [name=categoryFilter]", "interest");
  await until(contains(translate("en", "memory.noMatches")));

  const token = crypto.randomUUID();
  const mockPeer = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
  await fill("#memoryPeers [name=core_url]", "https://core.test");
  await fill("#memoryPeers [name=core_token]", token);
  await click("#memoryPeers [type=submit]");
  await until('$("#memoryPeers [name=core_token]")?.value === ""');
  assert.equal((await context()).peer_auth.core, true);
  await click(button("sync"));
  await until(`$("#memoryAdvanced").innerText.includes("${translate("en", "memory.syncOk")}")`);
  assert.equal(mockPeer.mock.calls.at(-1).arguments[0], "https://core.test/api/context/system/sync");
});

test("the file picker previews Company rules, leaves personal details unchecked and explains expiry", options, async t => {
  const { account, context, settings, run, until, click, fill } = await fixture(t);
  await account("register");
  await settings();
  await run('$("#language").onchange({ target: { value: "es" } })');
  await click(button("import"));
  await fill(dialog + " [name=scope]", "global");
  await run(`(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["First draft"], "draft.txt"));
    $("#memoryDrop").dispatchEvent(new DragEvent("drop", { dataTransfer }));
  })()`);
  assert.ok(await run('$("#memoryFile").innerText.includes("draft.txt") && $("#memoryDialog [name=text]").disabled'));
  await click(button("removeFile"));
  assert.equal(await run('$("#memoryDialog [name=text]").disabled'), false);
  await run(`(() => {
    const input = $("#memoryDialog [name=file]");
    const transfer = new DataTransfer();
    transfer.items.add(new File(["Use sentence case\\nEmail pat@example.org"], ".cursorrules", { type: "text/plain" }));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await click(dialog + " [type=submit]");
  await until(visible("#memoryDialog [data-index='1']"));
  const summary = await run('$("#memoryDialog").innerText');
  assert.ok(summary.includes(translate("es", "memory.secret_removed")));
  assert.ok(summary.includes(translate("es", "memory.targetGlobal")));
  assert.equal(await run(`$("#memoryDialog [data-index='1'] [name=selected]").checked`), false);
  assert.ok(await run(`$("#memoryDialog [data-index='1'] [name=content]").value.includes("[REDACTED]")`));
  const later = Date.now() + 31 * 60_000;
  t.mock.method(Date, "now", () => later);
  await click(dialog + " [type=submit]");
  await until(`$("#memoryDialog").innerText.includes("${translate("es", "memory.expired")}")`);
  assert.deepEqual((await context("?scope=all")).entries, []);
});

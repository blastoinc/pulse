import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import "./adapter.js";
const { html } = await import("../src/ui.ts");

// Run the actual inline header and catalogs in the hosted Linux runner's Chrome.
async function exercise() {
  function check(ok, message) {
    if (!ok) throw Error(message);
  }
  const key = (key, options) => document.activeElement.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const apps = ["command-center", "pulse", "bots"].map((id, i) => ({
    id, name: ["Command Center", "Blasto Pulse", "Blasto Bots"][i],
    icon_key: id, web_url: "https://" + id + ".test",
  }));
  let payload, opened, requests = 0;
  window.open = (...args) => { opened = args; };
  window.fetch = async (url, options) => {
    check(url === "/api/app-switcher" && options.headers["X-Pulse-User"] === "user", "scoped fetch");
    requests++;
    return { ok: true, json: async () => ({ switcher: payload }) };
  };
  for (lang of ["en", "es"]) for (const dark of [true, false]) {
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
    payload = { current_app: "pulse", revision: 1, entitled_apps: apps.slice(1, 2) };
    switcher.reset({ id: "user" });
    await tick();
    const single = $("#switcher button");
    check(single && single.getAttribute("aria-haspopup") === "menu" && single.getAttribute("aria-expanded") === "false", "single app dropdown");
    check(single.getAttribute("aria-label") === t("switcher_aria_label"), "single trigger locale");
    check($("header").offsetHeight === 56 && single.offsetHeight >= 44 && single.offsetWidth >= 44, "header and tap size");
    check($(".blasto-topbar-nav") && $("#logout"), "product slot and sign out");
    payload = { ...payload, revision: 2, entitled_apps: apps };
    window.dispatchEvent(new Event("entitlements-changed"));
    await tick();
    const trigger = $("#switcher button");
    check(trigger.ariaLabel === t("switcher_aria_label"), "trigger locale");
    check(trigger.classList.contains("app-grid") && trigger.querySelector("svg.grid"), "nine dot trigger");
    check(getComputedStyle(trigger).display !== "none" && trigger.offsetParent !== null, "trigger visible");
    trigger.click();
    const menu = $('[role="menu"]'), rows = menu.children;
    check($(".popup").offsetWidth <= 280 && trigger.ariaExpanded === "true", "menu");
    check(rows.length === 3 && rows[0].textContent.includes("Command Center") && rows[1].ariaCurrent === "page", "order");
    check(rows[0].textContent.includes(t("switcher_desc_command_center")), "description");
    check(rows[1].textContent.includes(t("switcher_desc_pulse")), "current description");
    key("ArrowUp");
    check(document.activeElement === rows[2], "wrap");
    key("ArrowDown");
    check(document.activeElement === rows[0], "wrap back");
    key("End");
    check(document.activeElement === rows[2], "end");
    key("Home");
    key("ArrowDown");
    key(" ");
    check(document.activeElement === trigger && $(".popup").hidden, "current returns focus");
    trigger.click();
    $("main").click();
    check($(".popup").hidden && document.activeElement === trigger, "outside");
    trigger.click();
    key("Escape");
    check($(".popup").hidden && document.activeElement === trigger, "escape");
    trigger.click();
    rows[2].dispatchEvent(new MouseEvent("auxclick", { button: 1 }));
    check(opened.join(" ") === "https://bots.test _blank noopener,noreferrer", "middle click");
    $("#theme").focus();
    key("k", { metaKey: true });
    const input = $("#switcher input");
    check($("dialog").open && $("dialog").offsetWidth === 480 && document.activeElement === input, "quick jump");
    check(!key("Tab", { shiftKey: true }) && document.activeElement === input, "trap");
    input.value = "none";
    input.oninput();
    check($(".empty").textContent === t("switcher_no_results"), "localized no matches");
    input.value = "BlaSTo";
    input.oninput();
    key("ArrowDown");
    check(input.getAttribute("aria-activedescendant") === "app-results-bots", "filtered selection");
    opened = null;
    key("Enter", { ctrlKey: true });
    check(opened[0] === apps[2].web_url && document.activeElement === $("#theme"), "jump and restore");
    key("k", { ctrlKey: true });
    key("Escape");
    check(!$("dialog").open && document.activeElement === $("#theme"), "escape");
    payload = { ...payload, revision: 0, entitled_apps: [] };
    window.dispatchEvent(new Event("entitlements-changed"));
    await tick();
    check($("#switcher button") && $("#switcher button").getAttribute("aria-haspopup") === "menu", "dropdown remains");
    switcher.reset();
  }
}

test("switcher browser interactions in both languages and themes", {
  skip: !process.env.GITHUB_ACTIONS && !process.env.CHROME_BIN,
}, () => {
  const dir = mkdtempSync(tmpdir() + "/pulse-browser-");
  try {
    const file = dir + "/header.html";
    const page = html("en").split("      function syncLanguage()")[0];
    writeFileSync(file, page + '(' + exercise.toString() + ')().then(() => document.body.textContent="passed",' +
      ' error => document.body.textContent=error.stack)</script></body></html>');
    let output = "";
    try {
      output = execFileSync(process.env.CHROME_BIN || "google-chrome", [
        "--headless", "--no-sandbox", "--disable-gpu", "--user-data-dir=" + dir + "/profile",
        "--window-size=1280,800",
        "--virtual-time-budget=3000", "--dump-dom", pathToFileURL(file).href,
      ], { encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      output = error.stdout || "";
      if (!output) throw error;
    }
    assert.match(output.split("<body>")[1]?.slice(0, 500) ?? "", /^passed/);
  } finally {
    try { execFileSync("pkill", ["-f", dir + "/profile"], { stdio: "ignore" }); } catch {}
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch {}
  }
});

async function chromeSession(dir) {
  const port = 9300 + Math.floor(Math.random() * 200);
  const chrome = spawn(process.env.CHROME_BIN || "google-chrome", [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--user-data-dir=" + dir + "/profile",
    "--remote-debugging-port=" + port, "about:blank",
  ], { stdio: "ignore" });
  let version;
  for (let i = 0; i < 40 && !version; i++) {
    try { version = await (await fetch("http://127.0.0.1:" + port + "/json/version")).json(); }
    catch { await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  if (!version) throw Error("chrome debugging");
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let next = 0;
  const pending = new Map();
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) pending.get(message.id)(message);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++next;
    pending.set(id, message => message.error ? reject(Error(message.error.message)) : resolve(message.result));
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  return { chrome, ws, send };
}

test("switcher stays visible and tappable on mobile web viewports", {
  skip: !process.env.GITHUB_ACTIONS && !process.env.CHROME_BIN,
}, async () => {
  const dir = mkdtempSync(tmpdir() + "/pulse-mobile-");
  const payload = {
    current_app: "pulse", revision: 1,
    entitled_apps: ["command-center", "core", "vibe", "pulse", "bots", "admin"].map(id => ({
      id, name: id, icon_key: id, web_url: "https://" + id + ".test",
    })),
  };
  const page = html("en", undefined, "", "", "", payload).split("      function syncLanguage()")[0] + "</script></body></html>";
  let session;
  try {
    session = await chromeSession(dir);
    const target = await session.send("Target.createTarget", { url: "about:blank" });
    const attached = await session.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    const sessionId = attached.sessionId;
    await session.send("Page.enable", {}, sessionId);
    for (const width of [375, 430]) {
      const file = dir + "/mobile-" + width + ".html";
      writeFileSync(file, page);
      await session.send("Emulation.setDeviceMetricsOverride", {
        width, height: 812, deviceScaleFactor: 1, mobile: true,
      }, sessionId);
      const loaded = new Promise(resolve => {
        const onMessage = event => {
          const message = JSON.parse(event.data);
          if (message.method === "Page.loadEventFired" && message.sessionId === sessionId) {
            session.ws.removeEventListener("message", onMessage);
            resolve();
          }
        };
        session.ws.addEventListener("message", onMessage);
      });
      await session.send("Page.navigate", { url: pathToFileURL(file).href }, sessionId);
      await loaded;
      const result = await session.send("Runtime.evaluate", {
        returnByValue: true,
        expression: `(() => {
          const trigger = document.querySelector("#switcher .app-grid");
          const header = document.querySelector("header.blasto-topbar");
          const logout = document.querySelector("#logout");
          if (!trigger || !header) return "missing switcher";
          if (logout) logout.hidden = false;
          const style = getComputedStyle(trigger);
          if (style.display === "none" || style.visibility === "hidden") return "hidden";
          if (trigger.offsetWidth < 44 || trigger.offsetHeight < 44) return "tap target";
          if (trigger.getAttribute("aria-label") !== "Switch Blasto app") return "label";
          if (innerWidth !== ${width}) return "viewport " + innerWidth;
          const box = trigger.getBoundingClientRect();
          if (box.top < 0 || box.left < 0 || box.right > innerWidth || box.bottom > header.getBoundingClientRect().bottom + 1)
            return "offscreen";
          if (header.scrollWidth > innerWidth + 1) return "header overflow " + header.scrollWidth;
          trigger.click();
          const popup = document.querySelector("#switcher .popup");
          if (!popup || popup.hidden) return "menu";
          const menuBox = popup.getBoundingClientRect();
          if (menuBox.left < 0 || menuBox.right > innerWidth + 1) return "menu overflow";
          if (popup.querySelectorAll("[role=menuitem]").length !== 6) return "apps";
          if (![...popup.querySelectorAll("small")].some(node => node.textContent.trim())) return "descriptions";
          return "passed";
        })()`,
      }, sessionId);
      assert.equal(result.result.value, "passed", "viewport " + width + ": " + result.result.value);
    }
  } finally {
    try { session?.ws.close(); } catch {}
    try { session?.chrome.kill(); } catch {}
    try { execFileSync("pkill", ["-f", dir + "/profile"], { stdio: "ignore" }); } catch {}
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch {}
  }
});

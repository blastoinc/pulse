import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
    check($("header").offsetHeight === 56 && single.offsetHeight === 32, "header size");
    check($(".blasto-topbar-nav") && $("#logout"), "product slot and sign out");
    payload = { ...payload, revision: 2, entitled_apps: apps };
    window.dispatchEvent(new Event("entitlements-changed"));
    await tick();
    const trigger = $("#switcher button");
    check(trigger.ariaLabel === t("switcher_aria_label"), "trigger locale");
    check(trigger.textContent.includes("Blasto Pulse") && trigger.textContent.includes("▾"), "label and chevron");
    const icon = $("#switcher img");
    check(icon.alt === "" && icon.width === 20 && (getComputedStyle(icon).boxShadow !== "none") === dark, "tile");
    trigger.click();
    const menu = $('[role="menu"]'), rows = menu.children;
    check($(".popup").offsetWidth === 240 && trigger.ariaExpanded === "true", "menu");
    check(rows.length === 3 && rows[0].textContent === "Command Center" && rows[1].ariaCurrent === "page", "order");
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

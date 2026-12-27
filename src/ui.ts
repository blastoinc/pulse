import { quickJumpStyle, switcherList, switcherUI } from "./ui.switcher.ts";
import { headerStyle, style } from "./ui.style.ts";
import { memoryStyle, memoryUI } from "./ui.memory.ts";
// Generated from src/blasto-ui by scripts/sync-ui.js.
import ui from "./blasto-ui.json" with { type: "json" };
import { catalogs, messageFor, translate } from "./i18n/catalog.ts";
import type { Language } from "./i18n/languages.ts";
import { normalizeLanguage } from "./ui.locale.ts";
import { INTL_LOCALES } from "./i18n/locale-format.ts";
import { formatLocalized } from "./i18n/datetime.ts";
import { renderMarkdown } from "./ui.markdown.ts";

type Translate = (key: string) => string;

/** The shared Blasto header. Below 768px the kit shows the menu button in place of the app switcher. */
const topbar = (t: Translate, actions: string, signedIn = false) => `<header class="blasto-topbar">
      <button id="menu" type="button" class="icon-btn blasto-topbar-menu" aria-controls="navSheet" aria-expanded="false" data-label="menu" aria-label="${t("menu")}">☰</button>
      <div class="blasto-app-switcher"><button type="button" class="blasto-app-switcher-btn" data-blasto-app-switcher data-label="switcher_aria_label" aria-label="${t("switcher_aria_label")}"></button></div>
      <a class="blasto-topbar-brand" href="/"><img src="/repo-icons/pulse.svg" alt=""><span class="blasto-topbar-name">Blasto Pulse</span></a>
      <span id="pageTitle" class="blasto-topbar-title"></span>
      <span class="blasto-topbar-spacer"></span>
      <div class="blasto-topbar-actions">${actions}</div>
      <div class="blasto-topbar-account"><button id="logout" type="button" data-action="logout" class="btn btn-secondary"${signedIn ? "" : " hidden"}>${t("logout")}</button></div>
      <div id="logoutError" class="action-error" role="alert" hidden></div>
    </header>`;

/** The mobile menu. It always starts with the same apps as the switcher. */
const navSheet = (t: Translate, sections = "") => `<div class="blasto-nav-backdrop" hidden></div>
    <div id="navSheet" class="blasto-nav-sheet" data-label="menu" aria-label="${t("menu")}" hidden>
      <div class="sheet-head"><span data-text="menu">${t("menu")}</span><button type="button" class="icon-btn" data-blasto-nav-close data-label="closeMenu" aria-label="${t("closeMenu")}">✕</button></div>
      <div data-blasto-app-list></div>${sections}
    </div>`;

/** Server values as inline script text. */
const inline = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

/** The page for one visitor. It is never stored, so it carries only what differs between visits and links the rest. */
export function html(
  links: Record<PageFile, string>, capabilities: unknown, lang: Language, preferred?: Language,
  ssoLogin = "", ssoError = "", turnstileSiteKey = "", switcherPayload: unknown = null,
) {
  const t = (key: string) => translate(lang, key);
  const languages = '<option value="en" lang="en">' + t("english") + '</option><option value="es" lang="es"' +
    (lang === "es" ? " selected" : "") + ">" + t("spanish") + "</option>";
  const themeControl = '<div data-blasto-theme-control data-label="themeLabel" aria-label="' + t("themeLabel") + '"></div>';
  return String.raw`<!doctype html>
<html lang="${lang}" dir="ltr" data-module="pulse" data-blasto-module="pulse">
  <head>
    ${ui.head}
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>${t("title")}</title>
    <link rel="icon" type="image/svg+xml" href="/repo-icons/pulse.svg">
    <link rel="stylesheet" href="${links["app.css"]}">
  </head>
  <body>
    ${topbar(t, `
        <select id="language" aria-label="${t("language")}">${languages}</select>
        <button id="theme" type="button" class="icon-btn" popovertarget="appearance" data-label="appearance" aria-label="${t("appearance")}">◐</button>
      `)}
    <div id="switcher-status" class="blasto-sr-only" role="status"></div>
    <div id="appearance" popover>
      <span class="eyebrow" data-text="appearance">${t("appearance")}</span>
      ${themeControl}
    </div>
    <nav class="wrap" data-label="pages" aria-label="${t("pages")}"></nav>
    <main><p role="status" data-text="loading">${t("loading")}</p></main>
    <footer>${t("footer")}</footer>
    ${navSheet(t, `
      <div id="sheetPages" class="sheet-section"></div>
      <div class="sheet-section">
        <span class="eyebrow" data-text="appearance">${t("appearance")}</span>
        ${themeControl}
        <label><span data-text="language">${t("language")}</span><select id="sheetLanguage">${languages}</select></label>
      </div>
      <div id="sheetAccount" class="sheet-section"></div>`)}
    <dialog id="quickJump" data-label="switcher_menu_label" aria-label="${t("switcher_menu_label")}">
      <div class="search">
        <svg width="16" height="16" aria-hidden="true" stroke="currentColor" fill="none"><circle cx="6" cy="6" r="5"/><path d="M10 10l5 5"/></svg>
        <input role="combobox" aria-expanded="true" aria-controls="quickJumpApps" aria-autocomplete="list" data-label="switcher_search_placeholder" aria-label="${t("switcher_search_placeholder")}"><kbd>${"Esc"}</kbd>
      </div>
      <div id="quickJumpApps" role="listbox" data-label="switcher_menu_label" aria-label="${t("switcher_menu_label")}"></div>
      <div aria-live="polite"></div>
    </dialog>
    <script>
      const pageLanguage = ${inline(lang)}, preferredLanguage = ${inline(preferred ?? null)};
      const initialSwitcher = ${inline(switcherPayload)};
      const ssoLogin = ${inline(ssoLogin)}, ssoError = ${inline(ssoError)};
      const turnstileSiteKey = ${inline(turnstileSiteKey)};
      const cap = ${inline(capabilities)};
    </script>
    <script src="${links["kit.js"]}"></script>
    <script src="${links["app.js"]}"></script>
  </body>
</html>
`;
}

// Fetch article text through the authenticated endpoint only.
const uiCatalogs = JSON.stringify(catalogs, (key, value) =>
  key.startsWith("doc.") ? undefined : value,
).replaceAll("<", "\\u003c");

// The same bytes for every visitor. Values for one visit belong in the inline script of html().
const appScript = String.raw`
      const $ = (s) => document.querySelector(s),
        main = $("main");
      const esc = (v) =>
        String(v ?? "")
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
          .replaceAll('"', "&quot;")
          .replaceAll("'", "&#39;");
      const catalogs = ${uiCatalogs};
      const locales = ${JSON.stringify(INTL_LOCALES)};
      const normalize = ${normalizeLanguage};
      const formatLocalized = ${formatLocalized};
      const markdown = ${renderMarkdown};
      const device = globalThis.navigator;
      let lang =
        preferredLanguage ||
        normalize(localStorage.locale) ||
        [...(device?.languages || []), device?.language]
          .map(normalize)
          .find(Boolean) ||
        pageLanguage;
      const messageFor = ${messageFor};
      const t = (key, vars) => messageFor(catalogs[lang], key, vars);
      const dateTime = (value) => formatLocalized(value, locales[lang]);
      ${switcherUI}
      function syncLanguage() {
        switcher.render();
        document.documentElement.lang = lang;
        document.documentElement.dir = "ltr";
        document.title = t("title");
        $("footer").textContent = t("footer");
        $("#language").ariaLabel = t("language");
        $("#language").value = $("#sheetLanguage").value = lang;
        $("#logout").textContent = t("logout");
        for (const node of document.querySelectorAll("[data-text]")) node.textContent = t(node.dataset.text);
        for (const node of document.querySelectorAll("[data-label]")) node.ariaLabel = t(node.dataset.label);
        // The kit writes each control once, so empty them to pick up the new language.
        for (const node of document.querySelectorAll("[data-blasto-theme-control]")) node.replaceChildren();
        BlastoUI.syncThemeControls();
      }
      syncLanguage();
      let turnstileLoading;
      if (ssoError) history.replaceState(null, "", "/");
      let currentTab, currentKey, authMode, pendingLanguage, sharedProject;
      let loginError = ssoError ? t(ssoError) : "", loginErrorKey = ssoError || "";
      $("#language").onchange = async (event) => {
        lang = localStorage.locale = normalize(event.target.value);
        syncLanguage();
        // Keep unsaved form values while replacing translated markup.
        // The memory panel reloads its own scoped controls, including file and token fields.
        const controls = () => [
          ...(main.querySelectorAll?.("input, select, textarea") ?? []),
        ].filter(field => !field.closest?.("#memoryPanel"));
        const previous = controls();
        const unsaved = BlastoUI.hasUnsavedChanges();
        if (!user) {
          pendingLanguage = lang;
          if (loginErrorKey) loginError = t(loginErrorKey);
          if (authMode) auth(authMode);
        } else {
          if (chatKey !== chatPrefix + user.id + "." + lang) loadChat();
          const project = sharedProject;
          try {
            await Promise.all([saveLanguage(), page(currentTab, currentKey)]);
            if (project && currentTab === 2) await sharing(project);
          } catch (e) {
            return report(e);
          }
        }
        controls().forEach((field, i) => {
          const old = previous[i];
          if (
            !old ||
            old.name !== field.name ||
            old.id !== field.id ||
            old.type !== field.type
          )
            return;
          if (field.id === "helpCategory" || field.name === "question") return;
          if (field.type === "checkbox") field.checked = old.checked;
          else field.value = old.value;
        });
        if (unsaved) {
          for (const id of ["#settings", "#plan"]) {
            const form = $(id);
            if (form) BlastoUI.setFormDirty(form, true);
          }
        }
        if (user && currentTab === 1 && $("#cards")) cards();
        if (user && currentTab === 3) $('#helpPanel input')?.oninput?.();
      };
      $("#sheetLanguage").onchange = (event) => $("#language").onchange(event);
      async function saveLanguage() {
        try {
          await api("settings", { preferred_language: lang }, "PATCH");
        } catch (e) {
          report(e);
        }
      }
      /** start is the bootstrap answer, which spares the first view and the app menu their own requests. */
      async function signedIn(account, start) {
        loginError = "";
        loginErrorKey = "";
        user = account;
        $("#logout").hidden = false;
        switcher.reset(account, start?.switcher);
        runs = start?.runs ?? null;
        prefill = start?.prefill ?? {};
        if (pendingLanguage) {
          await saveLanguage();
          pendingLanguage = null;
        } else if (user.preferred_language) {
          lang = user.preferred_language;
          syncLanguage();
        }
        loadChat();
        const target = helpTarget();
        loadTheme();
        return target ? page(3, target) : page(0, undefined, undefined, !!start);
      }
      const human = (v) => esc(t(v));
      // variant: true for the primary action, or the name of another kit variant.
      const btn = (label, action, key = "", variant = "secondary") =>
        '<button type="button" data-action="' +
        action +
        '" data-key="' +
        esc(key) +
        '" class="btn btn-' +
        (variant === true ? "primary" : variant || "secondary") +
        '">' +
        esc(label) +
        "</button>";
      const strip = (kind, label, summary) =>
        '<div class="status-strip" role="status" data-kind="' + kind + '"><span class="pill pill-' + kind + '">' +
        label + '</span><span class="status-strip-summary">' + summary + "</span></div>";
      const themeControl = () =>
        '<div data-blasto-theme-control aria-label="' + t("themeLabel") + '"></div>';
      const field = (
        label,
        name,
        placeholder = "",
        type = "text",
        v = "",
        optional = false,
      ) =>
        "<label>" +
        esc(label) +
        '<input type="' +
        type +
        '" name="' +
        name +
        '" placeholder="' +
        esc(placeholder) +
        '" value="' +
        esc(v) +
        '" ' +
        (optional ? "" : "required") +
        "></label>";
      const longField = (
        label,
        name,
        placeholder = "",
        v = "",
        optional = false,
        rows = 4,
      ) =>
        "<label>" +
        esc(label) +
        '<textarea name="' +
        name +
        '" rows="' +
        rows +
        '" placeholder="' +
        esc(placeholder) +
        '" ' +
        (optional ? "" : "required") +
        ">" +
        esc(v) +
        "</textarea></label>";
      const option = (v, t, selected = false) =>
        '<option value="' +
        esc(v) +
        '" ' +
        (selected ? "selected" : "") +
        ">" +
        esc(t) +
        "</option>";
      const citationList = (items) =>
        (items || []).map((item) =>
          "<p><b>" + esc(t(item.source)) + "</b> · <a href=\"" + esc(item.url) +
          "\" target=\"_blank\" rel=\"noopener noreferrer\">" + esc(item.title) + "</a>" +
          (item.author ? " · " + esc(item.author) : "") +
          (item.timestamp ? "<br>" + esc(dateTime(item.timestamp)) : "") +
          (item.snippet ? "<br>" + esc(item.snippet) : "") +
          (item.score == null ? "" : " · " + esc(String(item.score))) +
          "</p>",
        ).join("") || "<p>" + t("noPublicEvidence") + "</p>";
      const check = (name, v, on, label = t(v)) =>
        '<label class="choice"><input type="checkbox" name="' +
        name +
        '" value="' +
        esc(v) +
        '" ' +
        (on ? "checked" : "") +
        ">" +
        esc(label) +
        "</label>";
      const canEdit = () => user?.role !== "viewer";
      const submit = (label, variant = "primary") =>
        '<div class="form-actions"><button class="btn btn-' + variant + '">' + label + "</button></div>";
      const turnstileWidget = (action) =>
        turnstileSiteKey
          ? '<div class="cf-turnstile" data-sitekey="' +
            esc(turnstileSiteKey) +
            '" data-action="' +
            action +
            '"></div>'
          : "";
      function mountTurnstile() {
        if (!turnstileSiteKey) return;
        const render = () => {
          for (const el of main.querySelectorAll?.(".cf-turnstile") ?? []) {
            if (el.dataset.ready) continue;
            el.dataset.ready = "1";
            el.dataset.widgetId = globalThis.turnstile.render(el, {
              sitekey: turnstileSiteKey,
              // The normal widget is 300px wide, which overflows the card on small phones.
              size: el.clientWidth && el.clientWidth < 300 ? "compact" : "normal",
              action: el.dataset.action,
            });
          }
        };
        if (globalThis.turnstile) return render();
        turnstileLoading ??= new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
          script.async = true;
          script.defer = true;
          script.onload = resolve;
          script.onerror = reject;
          document.head.appendChild(script);
        });
        turnstileLoading.then(render).catch(() => {});
      }
      function resetTurnstile(form) {
        const widget = form.querySelector?.(".cf-turnstile");
        if (widget?.dataset.widgetId && globalThis.turnstile)
          globalThis.turnstile.reset(widget.dataset.widgetId);
      }
      // Page numbers and names in menu order.
      const tabs = () => [
        [0, t("discover")],
        [1, t("opportunities")],
        [4, t("worksheets")],
        [2, t("settings")],
        [3, t("helpTitle")],
      ];
      // Lists stay in memory until sign-out, so a view opened before appears at once. runs is null before the first load.
      let user,
        opps = [],
        runs = null,
        prefill = {},
        sheets = [],
        views = 0,
        changes = 0,
        reset = location.hash.match(/^#reset=(.+)$/)?.[1];
      if (reset) history.replaceState(null, "", "/");
      const notice = (message, kind = "success") => BlastoUI.toast(message, { kind });
      let themeChanges = 0, themeSaving = Promise.resolve();
      BlastoUI.initTheme({
        onChange(theme_preference) {
          const change = ++themeChanges, account = user;
          const popover = $("#appearance");
          if (popover.matches?.(":popover-open")) popover.hidePopover();
          if (!account) return notice(t("themeLocal"));
          // Save in order, so Core ends up with the last choice.
          themeSaving = themeSaving.then(async () => {
            const saved = user === account &&
              await api("profile/theme", { theme_preference }, "PUT").catch(() => null);
            if (change === themeChanges && user === account)
              notice(t(saved?.synced ? "themeSaved" : "themeLocal"));
          });
        },
      });
      BlastoUI.initNavSheet($("#navSheet"));
      matchMedia("(min-width: 768px)").addEventListener("change", () => BlastoUI.closeNavSheet());
      // The Core profile wins over this browser's copy. Without Core, the copy stays.
      async function loadTheme() {
        const account = user, change = themeChanges;
        const profile = await api("profile/theme").catch(() => null);
        if (profile?.synced && user === account && change === themeChanges)
          BlastoUI.initTheme({ profilePreference: profile.theme_preference });
      }
      async function api(path, data, method = data ? "POST" : "GET", download = false) {
        const multipart = typeof FormData !== "undefined" && data instanceof FormData;
        const response = await fetch("/api/" + path, {
          method,
          headers: {
            "Accept-Language": lang,
            ...(!multipart && { "Content-Type": "application/json" }),
            ...(user && (path === "help/ask" || path === "settings" || path === "profile/theme" || path.startsWith("trust/")
              || /^(research|opportunities|worksheets|context)\b/.test(path))
              ? { "X-Pulse-User": user.id } : {}),
          },
          body: multipart ? data : data ? JSON.stringify(data) : undefined,
        });
        if (download && response.ok) return response.blob();
        const result = await response.json();
        if (!response.ok) {
          if (response.status === 402 && result.code === "LICENSE_SUSPENDED") { switcher.reset(); location.reload(); }
          if (response.status === 401 && user && !result.code && !path.startsWith("auth/")) auth("login");
          throw Object.assign(new Error(result.error), result, { status: response.status });
        }
        return result;
      }
      ${memoryUI}
      function loginAlertBody(message) {
        return '<svg class="login-alert-icon" width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">' +
          '<circle cx="14" cy="14" r="12" fill="none" stroke="currentColor" stroke-width="2.6"/>' +
          '<path d="M14 8v8" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/>' +
          '<circle cx="14" cy="20" r="1.7" fill="currentColor"/></svg><strong>' +
          esc(message) + "</strong>";
      }
      function loginAlertMarkup() {
        return '<div id="loginAlert" class="login-alert" role="alert" aria-live="assertive" aria-atomic="true" tabindex="-1"' +
          (loginError ? "" : " hidden") + ">" +
          (loginError ? loginAlertBody(loginError) : "") +
          "</div>";
      }
      function revealLoginAlert() {
        const banner = $("#loginAlert");
        if (!banner || !loginError) return;
        banner.hidden = false;
        banner.scrollIntoView?.({ block: "center", inline: "nearest" });
        banner.focus?.({ preventScroll: true });
      }
      function loginFailureMessage(error) {
        // Signup errors carry a stable code in error and the localized text in message.
        const value = (error?.ok === false && error.message) || error?.error;
        const text = typeof value === "string" ? value.trim() : "";
        if (text) return text;
        return t("loginNetwork");
      }
      function showLoginError(error) {
        loginErrorKey = "";
        loginError = loginFailureMessage(error);
        if (!authMode) auth("login");
        const banner = $("#loginAlert");
        if (!banner) {
          auth(authMode || "login");
          return;
        }
        banner.hidden = false;
        banner.innerHTML = loginAlertBody(loginError);
        revealLoginAlert();
      }
      function auth(mode) {
        BlastoUI.closeNavSheet();
        switcher.reset();
        user = runs = null;
        prefill = {};
        opps = [];
        sheets = [];
        views++;
        $("#logout").hidden = true;
        $("#logoutError").hidden = true;
        loadChat();
        if (ssoLogin) mode = "login";
        if (authMode && authMode !== mode) {
          loginError = "";
          loginErrorKey = "";
        }
        authMode = mode;
        const creating = mode === "setup" || mode === "register";
        for (const key of ["nav", "#sheetPages", "#sheetAccount"]) $(key).innerHTML = "";
        const names = {
          setup: t("ownerSetup"),
          login: t("login"),
          register: t("register"),
          "forgot-password": t("requestReset"),
          "reset-password": t("reset"),
        };
        // Phones show either the title or the app name. The card has the heading, so the bar keeps the name.
        $("#pageTitle").textContent = "";
        main.innerHTML =
          '<div class="blasto-signin"><article class="blasto-signin-card"><h1>' +
          names[mode] +
          "</h1><p>" +
          t("intro") +
          "</p>" +
          loginAlertMarkup() +
          (ssoLogin
            ? '<a class="btn btn-primary" href="' + ssoLogin + '">' + t("ssoLogin") + "</a>"
            : localAuth(mode, names, creating)) +
          "</article></div>";
        mountTurnstile();
        revealLoginAlert();
      }
      function localAuth(mode, names, creating) {
        const link = (label, next) => btn(label, "auth", next, "ghost");
        return '<form id="auth" data-mode="' +
          mode +
          '">' +
          (mode === "reset-password"
            ? ""
            : field(t("email"), "email", t("exampleEmail"), "email")) +
          (mode === "forgot-password"
            ? ""
            : field(t("password"), "password", t("passwordHint"), "password")) +
          (creating ? field(t("inviteCode"), "invite_code") : "") +
          turnstileWidget(mode) +
          submit(names[mode]) +
          "</form>" +
          (creating
            ? '<details><summary>' + t("needInvite") +
              '</summary><form id="waitlist">' +
              field(t("waitlistName"), "name") +
              field(t("email"), "email", t("exampleEmail"), "email") +
              turnstileWidget("waitlist") +
              submit(t("joinWaitlist")) +
              '</form><a href="https://blasto.dev/#waitlist" target="_blank" rel="noopener noreferrer">' +
              t("waitlistSite") + "</a></details>"
            : "") +
          (mode === "setup"
            ? ""
            : '<div class="blasto-signin-links">' +
              (mode === "login"
                ? link(t("register"), "register") + link(t("forgot"), "forgot-password")
                : link(t("login"), "login")) +
              "</div>");
      }
      function questions(list, w = {}) {
        return list
          .map((s) => {
            const label = (x) => (s.id === "scope" ? x : t(x));
            const selected = w.selections?.[s.id] ?? s.defaults;
            return (
              '<section id="sec-' +
              s.id +
              '"><fieldset><legend>' +
              human(s.label) +
              "</legend>" +
              (s.type === "dropdown"
                ? '<select name="' +
                  s.id +
                  '">' +
                  s.options
                    .map((x) => option(x, label(x), selected.includes(x)))
                    .join("") +
                  "</select>"
                : s.options
                    .map((x) => check(s.id, x, selected.includes(x), label(x)))
                    .join("")) +
              "<p>" +
              t("suggested") +
              " · " +
              esc(s.defaults.map(label).join(", ")) +
              "</p><label>" +
              t("notes") +
              '<textarea rows="2" name="note-' +
              s.id +
              '">' +
              esc(w.notes?.[s.id]) +
              "</textarea></label></fieldset></section>"
            );
          })
          .join("");
      }
      function answers(data, list) {
        const selections = {},
          notes = {};
        for (const s of list) {
          selections[s.id] = data.getAll(s.id);
          notes[s.id] = data.get("note-" + s.id);
        }
        return { selections, notes };
      }
      const chatPrefix = "pulse.help.";
      let chat = [], sending = false, chatKey;
      function loadChat() {
        const prefix = user && chatPrefix + user.id + ".";
        chatKey = prefix && prefix + lang;
        chat = [];
        sending = false;
        try {
          for (const key of Object.keys(sessionStorage)) {
            if (key.startsWith(chatPrefix) && (!prefix || !key.startsWith(prefix)))
              sessionStorage.removeItem(key);
          }
          if (chatKey) chat = JSON.parse(sessionStorage.getItem(chatKey) || "[]");
          if (!Array.isArray(chat)) chat = [];
          chat = chat.filter(m => m && ["user", "assistant"].includes(m.role) &&
            typeof m.content === "string" && m.content.trim() &&
            (!m.citations || (Array.isArray(m.citations) &&
              m.citations.every(c => c && typeof c.id === "string" && typeof c.title === "string")))
          ).slice(-24);
        } catch { chat = []; }
      }
      function storeChat() {
        chat = chat.slice(-24);
        try { sessionStorage.setItem(chatKey, JSON.stringify(chat)); } catch {}
      }
      function helpTarget() {
        return location.hash.match(/^#help\/(docs|assistant)$/)?.[1] ||
          location.search?.match(/[?&]help=(docs|assistant)(?:&|$)/)?.[1];
      }
      if (typeof window !== "undefined") {
        window.addEventListener("hashchange", () => {
          if (user && helpTarget()) return ifMayLeave(() => {
            // The address may have changed again while the question was open.
            const target = helpTarget();
            if (user && target) return page(3, target).catch(report);
          });
        });
      }
      function navigateHelp(view, article) {
        if (typeof history !== "undefined") {
          const url = new URL(location.href);
          url.searchParams.delete("help");
          url.hash = view ? "help/" + view : "";
          history.replaceState(null, "", url);
        }
        if (view) return page(3, view, article);
      }
      async function helpView(view, article) {
        const assistant = view === "assistant";
        main.innerHTML = "<h1>" + t("helpTitle") + '</h1><div class="row">' +
          btn(t("helpDocs"), "help", "docs", !assistant) +
          btn(t("helpAssistant"), "help", "assistant", assistant) +
          '</div><section id="helpPanel"></section>';
        const panel = $("#helpPanel");
        if (assistant) return renderChat();
        panel.textContent = t("loading");
        const data = await api("help/docs?lang=" + lang);
        if (panel !== $("#helpPanel")) return;
        panel.innerHTML = '<p>' + t("helpVersion", { version: esc(data.app_version) }) +
          '</p><div class="fields">' + field(t("search"), "query", "", "search", "", true) +
          '<label>' + t("helpCategory") + '<select id="helpCategory">' +
          option("", t("helpAll")) + data.categories.map(c => option(c, c)).join("") +
          '</select></label></div><div id="helpResults"></div>';
        const search = $('#helpPanel input'), category = $("#helpCategory");
        const fold = v => v.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
        function filter() {
          const terms = fold(search.value.trim()).split(/\s+/);
          $("#helpResults").innerHTML = data.articles.filter(doc => {
            const text = fold([doc.title, doc.category, doc.summary, doc.body, ...doc.keywords].join(" "));
            return (!category.value || doc.category === category.value) &&
              terms.every(term => text.includes(term));
          }).map(doc =>
            '<article class="card"><small>' + esc(doc.category) + '</small><details id="doc-' +
            esc(doc.id) + '"' + (article === doc.id ? " open" : "") +
            '><summary>' + esc(doc.title) + '<p>' + esc(doc.summary) +
            '</p></summary><div class="helpText markdown">' + markdown(doc.body) +
            '</div></details></article>'
          ).join("") || "<p>" + t("helpNone") + "</p>";
        }
        search.oninput = category.onchange = filter;
        filter();
        if (article) {
          const details = document.getElementById("doc-" + article);
          details?.querySelector("summary").focus();
          details?.scrollIntoView();
        }
      }
      function renderChat() {
        const panel = $("#helpPanel");
        panel.innerHTML = '<p>' + t("helpIntro") + '</p><div id="chat" role="log">' +
          chat.map(m => '<article class="card"><small>' +
            (m.role === "user" ? t("helpYou") : t("helpAssistant")) +
            '</small><div class="helpText' + (m.role === "user" ? " plain" : " markdown") + '">' +
            (m.role === "user" ? esc(m.content) : markdown(m.content)) +
            '</div><div class="row sources">' +
            (m.citations || []).map(c => btn(c.title, "citation", c.id)).join("") +
            '</div></article>').join("") +
          (sending ? strip("info", t("helpAssistant"), t("helpThinking")) : "") +
          '</div><form id="ask"><label>' + t("helpQuestion") +
          '<textarea rows="3" name="question" maxlength="4000" required' +
          (sending ? " disabled" : "") + '></textarea></label>' +
          (sending ? "" : submit(t("helpSend")) +
            (chat.length ? '<div class="action-group">' + btn(t("helpClear"), "clearChat", "", "ghost") + "</div>" : "")) +
          '</form>';
        $("#chat").scrollTop = $("#chat").scrollHeight;
      }
      async function ask(question) {
        if (sending) return;
        const content = question.trim();
        if (!content || content.length > 4000) throw problem(t("invalidHelp"));
        const thread = chat;
        thread.push({ role: "user", content });
        sending = true;
        renderChat();
        let failed;
        try {
          const result = await api("help/ask", {
            messages: thread.slice(-24).map(m => ({
              role: m.role, content: m.content.slice(0, 4000).trim(),
            })),
            language: lang, platform: "web", page: "help/assistant",
          });
          if (thread !== chat) return;
          thread.push({ role: "assistant", content: result.answer, citations: result.citations });
        } catch (e) {
          if (thread !== chat) return;
          thread.pop();
          failed = e;
        }
        sending = false;
        storeChat();
        if (currentTab === 3 && currentKey === "assistant") {
          renderChat();
          const input = $("#ask textarea");
          if (failed) input.value = content;
          input.focus();
        }
        if (failed) throw failed;
      }
      function renderNav() {
        const names = tabs();
        $("nav").innerHTML = $("#sheetPages").innerHTML = names
          .map(([i, name]) =>
            '<button type="button" class="nav-item" data-action="tab" data-key="' + i + '"' +
            (currentTab === i ? ' aria-current="page"' : "") + ">" + esc(name) + "</button>")
          .join("");
        $("#pageTitle").textContent = names.find(([i]) => i === currentTab)?.[1] ?? "";
        $("#sheetAccount").innerHTML = "<p>" + esc(user.email) + "</p>" + btn(t("logout"), "logout");
      }
      const loading = () => '<p role="status">' + t("loading") + "</p>";
      const recentRuns = () => runs
        ? runs
            .slice(0, 8)
            .map(
              (r) =>
                "<hr><b>" +
                esc(r.workflow) +
                "</b><p>" +
                esc(r.industry) +
                " · " +
                human(r.source) +
                " · " +
                (r.opportunity_ids.length === 1
                  ? t("idea")
                  : t("ideas", { count: r.opportunity_ids.length })) +
                "<br>" +
                dateTime(r.created_at) +
                "</p>" +
                btn(t("review"), "review", r.id),
            )
            .join("") || "<p>" + t("noRuns") + "</p>"
        : loading();
      /** Draws what is already in memory, then the current answer. fresh says that memory was just loaded. */
      async function page(tab, key, article, fresh = false) {
        // A later view or a sign-out makes the answers of this one irrelevant.
        const view = ++views, left = () => view !== views, seen = changes;
        main.oninput = null;
        sharedProject = null;
        currentTab = tab;
        currentKey = key;
        renderNav();
        main.innerHTML = loading();
        scrollTo(0, 0);
        if (tab === 3) return helpView(key, article);
        if (tab === 0) {
          main.innerHTML =
            "<small>" +
            t("discovery") +
            "</small><h1>" +
            t("friction") +
            "</h1><p>" +
            t("start") +
            "</p>" +
            '<div class="grid"><article class="card">' +
            (canEdit() ? '<form id="run"><h2>' +
            t("newRun") +
            '</h2><div class="fields">' +
            field(t("industry"), "industry", t("health"), "text", prefill.industry) +
            field(t("persona"), "persona", t("manager"), "text", prefill.persona) +
            "</div>" +
            longField(t("workflow"), "workflow", t("referrals"), prefill.workflow) +
            "<hr><h2>" +
            t("questions") +
            "</h2>" +
            questions(cap.prompts) +
            submit(t("run")) +
            '<div id="runStatus"></div></form>' : "<p>" + t("readOnly") + "</p>") +
            '</article><aside class="card"><small>' +
            t("history") +
            "</small><h2>" +
            t("recent") +
            '</h2><div id="recentRuns">' + recentRuns() +
            "</div></aside></div>";
          if (fresh) return;
          const latest = await api("research/runs");
          if (left()) return;
          const same = JSON.stringify(latest.runs) === JSON.stringify(runs);
          runs = latest.runs;
          if (!same) $("#recentRuns").innerHTML = recentRuns();
          // New suggestions never replace what is already typed.
          for (const name of ["industry", "persona", "workflow"]) {
            const input = $("#run [name=" + name + "]"), next = latest.prefill?.[name] ?? "";
            if (input && input.value === (prefill[name] ?? "")) input.value = next;
          }
          prefill = latest.prefill ?? {};
          return;
        }
        if (tab === 1) {
          const ready = runs && opps.length && (!key || runs.some((r) => r.id === key));
          if (ready) opportunityList(key);
          const before = ready && JSON.stringify([opps, runs]);
          const [found, latest] = await Promise.all([api("opportunities"), api("research/runs")]);
          if (left()) return;
          // A stress test that finished in the meantime is newer than this answer.
          if (seen === changes) opps = found.opportunities;
          runs = latest.runs;
          if (before === JSON.stringify([opps, runs])) return;
          // Something changed since this view was opened before. Keep the filters that are already set.
          const typed = ready && $("[name=search]").value;
          opportunityList(ready ? $("#source").value : key);
          if (typed) {
            $("[name=search]").value = typed;
            cards();
          }
          return;
        }
        if (tab === 4) {
          if (!key && sheets.length) worksheetList();
          if (!fresh) {
            const [found, plans] = await Promise.all([api("opportunities"), api("worksheets")]);
            if (left()) return;
            if (seen === changes) opps = found.opportunities;
            sheets = plans.worksheets;
          }
          const w = sheets.find((x) => x.id === key);
          return w ? worksheetView(w) : worksheetList();
        }
        const [found, { settings: s }, { license }] =
          await Promise.all([api("opportunities"), api("settings"), api("license/status")]);
        if (left()) return;
        opps = found.opportunities;
        const coreLink = s.core_url
          ? '<p><a class="btn btn-secondary" href="' + esc(s.core_url) + '" target="_blank" rel="noopener noreferrer">' +
            t("openCore") + "</a></p>"
          : "<p>" + t("coreMissing") + "</p>";
        main.innerHTML =
          "<small>" +
          esc(user.email) +
          "</small><h1>" +
          t("settings") +
          "</h1>" +
          '<article class="card"><h2>' + t("appearance") + "</h2><p>" + t("appearanceHint") +
          "</p>" + themeControl() + "</article>" +
          '<article class="card" id="memoryPanel" aria-labelledby="memoryTitle"><h2 id="memoryTitle">' +
          t("memory.title") + '</h2><div id="memoryView"></div><div id="memoryStatus" role="status"></div>' +
          '<dialog id="memoryDialog" aria-labelledby="memoryDialogTitle"></dialog></article>' +
          '<div class="grid"><div><article class="card"><h2>' +
          t("connections") +
          '</h2><form id="settings">' +
          check("notify", "notify", s.email_notifications) +
          "<p>" +
          t("memory") +
          "</p>" +
          (canEdit() ? submit(t("save")) : "<p>" + t("readOnly") + "</p>") +
          '</form></article><details class="card"><summary>' +
          t("sharing") +
          "</summary>" +
          opps
            .map((o) =>
              o.workspace_id === user.workspace_id
                ? "<p>" + (canEdit() ? btn(o.title, "shares", o.id) : esc(o.title)) + "</p>"
                : "<p>" + t("shared") + " · " + esc(o.title) + "</p>",
            )
            .join("") +
          '<div id="sharing"></div></details></div><aside class="card"><h2>' +
          t("setup") +
          "</h2><p>" + t("setupHint") + "</p><h3>" + t("trust.health") + "</h3><p>" + t("trustLink") + "</p>" +
          coreLink +
          "<hr><b>" +
          t("license") +
          " · " +
          human(license.status) +
          "</b><p>" +
          dateTime(license.expires_at) +
          "</p><p>" + t("licenseHint") + "</p>" +
          btn(t("logout"), "logout") +
          "</aside></div>";
        BlastoUI.syncThemeControls();
        await memoryPanel();
      }
      function opportunityList(run) {
        main.innerHTML =
          "<small>" +
          t("ranked") +
          "</small><h1>" +
          t("opportunities") +
          '</h1><div id="runResult"></div><div class="fields">' +
          field(t("search"), "search", t("searchHint"), "search", "", true) +
          "<label>" +
          t("research") +
          '<select id="source">' +
          option("", t("allRuns")) +
          runs
            .map((r) => option(r.id, r.workflow, run === r.id))
            .join("") +
          '</select></label></div><div id="cards"></div>';
        main.oninput = cards;
        cards();
      }
      function opportunityCard(o) {
        const features = '<ul class="markdown">' + o.mvp_scope.map((x) => "<li>" + markdown(x) + "</li>").join("") + "</ul>";
        const badge = (text) => '<span class="tag">' + t(text) + "</span>";
        return '<article class="card"><div class="row"><h2>' +
          esc(o.title) +
          '</h2><span class="score">' +
          o.score.pulse_score +
          '<small> / 100</small></span></div>' +
          (o.kind ? badge("kind." + o.kind) : "") +
          (runs?.find((r) => r.id === o.run_id)?.source === "offline" ? badge("kind.starter") : "") +
          (o.solution ? '<div class="markdown">' + markdown(o.solution) + "</div>" : "") +
          "<h3>" + t("keyFeatures") + "</h3>" + features +
          "<h3>" + t("solves") + '</h3><div class="markdown">' +
          markdown(o.problem) +
          "</div>" +
          o.tags
            .map(
              (tag) =>
                '<span class="tag">' +
                (cap.lenses.includes(tag) ? human(tag) : esc(tag)) +
                "</span>",
            )
            .join("") +
          '<hr><div class="fields">' +
          Object.entries(o.score)
            .filter(([k]) => k !== "pulse_score")
            .map(
              ([k, v]) =>
                "<label>" +
                human(k) +
                " · " +
                v +
                '<progress max="100" value="' +
                v +
                '"></progress></label>',
            )
            .join("") +
          "</div><details><summary>" +
          t("evidence") +
          "</summary>" +
          o.evidence
            .map((x) => '<div class="markdown">' + markdown(x) + "</div>")
            .join("") +
          "<h3>" + t("publicWeb") + "</h3>" + citationList(o.citations) +
          "</details>" +
          (o.stress_test
            ? '<aside class="card"><h2>' +
              t("stress") +
              "</h2>" +
              Object.entries(o.stress_test)
                .filter(([k]) => k !== "citations")
                .map(
                  ([k, v]) =>
                    "<b>" +
                    human(k) +
                    "</b>" +
                    [v]
                      .flat()
                      .map((x) => '<div class="markdown">' + markdown(x) + "</div>")
                      .join(""),
                )
                .join("") +
              "<h3>" + t("publicWeb") + "</h3>" +
              citationList(o.stress_test.citations || o.citations) +
              "</aside>"
            : "") +
          '<div class="action-group">' +
          (canEdit() ? btn(t("stress"), "stress", o.id) : "") +
          (currentTab === 4 ? "" : btn(t("worksheet"), "worksheet", o.id)) +
          (canEdit() && o.workspace_id === user.workspace_id
            ? btn(t("send"), "send", o.id, true) + btn(t("deleteProject"), "delete", o.id, "danger")
            : "") +
          "</div></article>";
      }
      const projectOf = (w) => opps.find((o) => o.id === w.opportunity_id);
      const progress = (w) =>
        t("complete", { percent: w.completion_pct }) +
        '<progress max="100" value="' + w.completion_pct + '"></progress>';
      const exportLink = (w) =>
        '<a class="btn btn-secondary" href="/api/worksheets/' + w.id + '/export">' + t("export") + "</a>";
      function worksheetList() {
        main.innerHTML =
          "<small>" + t("planning") + "</small><h1>" + t("worksheets") + "</h1>" +
          (sheets
            .filter(projectOf)
            .sort((a, b) => projectOf(a).title.localeCompare(projectOf(b).title, lang))
            .map((w) =>
              '<article class="card"><h2>' + esc(projectOf(w).title) + "</h2><label>" + progress(w) + "</label>" +
              '<div class="action-group">' + btn(t("openWorksheet"), "openWorksheet", w.id, true) + exportLink(w) + "</div></article>")
            .join("") ||
            '<article class="card"><p>' + t("open") + "</p>" + btn(t("opportunities"), "tab", 1) + "</article>");
      }
      function worksheetView(w) {
        const o = projectOf(w);
        if (!o) return worksheetList();
        main.innerHTML =
          "<small>" + t("worksheet") + "</small><h1>" + esc(o.title) + "</h1>" +
          btn(t("allWorksheets"), "tab", 4) +
          '<details class="card"><summary>' + t("opportunity") + '</summary><div id="opportunity">' + opportunityCard(o) + "</div></details>" +
          '<div class="grid"><article class="card"><form id="plan" data-key="' + w.id + '">' +
          questions(w.sections, w) +
          (canEdit() ? submit(t("savePlan")) : "") +
          '</form></article><aside class="card"><h2>' + progress(w) + "</h2><p>" +
          t("confirm") +
          "</p><h2>" + t("publicWeb") + "</h2><p>" + t("publicWebHint") + "</p>" +
          citationList(o.citations) +
          "<h2>" + t("manualEvidence") + "</h2><p>" +
          ["Interviews", "Support tickets", "Time logs", "Paid pilots"].map((name) => t(name)).join(" · ") +
          "</p>" +
          w.sections.map((s) => '<p><a href="#sec-' + s.id + '">' + human(s.label) + "</a></p>").join("") +
          exportLink(w) +
          "</aside></div>";
      }
      function cards() {
        if (!$("#cards")) return;
        const q = $("[name=search]").value.toLowerCase(),
          run = $("#source").value;
        $("#cards").innerHTML =
          opps
            .filter(
              (o) =>
                (!run || o.run_id === run) &&
                [o.title, o.problem, o.target_customer, ...o.tags]
                  .join(" ")
                  .toLowerCase()
                  .includes(q),
            )
            .sort((a, b) => b.score.pulse_score - a.score.pulse_score)
            .map(opportunityCard)
            .join("") ||
          '<article class="card">' +
            t("noMatches") +
            " " +
            btn(t("discover"), "tab", 0) +
            "</article>";
      }
      async function sharing(k) {
        const { shares } = await api("projects/" + k + "/shares");
        sharedProject = k;
        $("#sharing").innerHTML =
          "<hr><h3>" +
          esc(opps.find((o) => o.id === k).title) +
          "</h3>" +
          shares
            .map((s) => "<p>" + esc(s.email) + " · " + human(s.role) + "</p>")
            .join("") +
          '<form id="share" data-key="' +
          k +
          '">' +
          field(t("account"), "email", "", "email") +
          "<label>" +
          t("access") +
          '<select name="role">' +
          option("viewer", t("viewer")) +
          option("editor", t("editor")) +
          "</select></label>" +
          submit(t("share")) +
          "</form>";
      }
      const problem = (message, status) =>
        Object.assign(new Error(message), { error: message, status });
      const errorText = (e) => (e.ok === false && e.message) || e.error || t("failed");
      function report(e) {
        if (!user && authMode) return showLoginError(e);
        notice(errorText(e), "error");
      }
      let asking = false;
      /** Asks about a step that loses data. Asks one question at a time. */
      async function agreed(message, confirmLabel) {
        if (asking) return false;
        asking = true;
        try { return await BlastoUI.confirmDialog(message, { danger: true, confirmLabel }); }
        finally { asking = false; }
      }
      /** Runs leave at once, or only after the person agrees to lose unsaved changes. */
      async function ifMayLeave(leave) {
        if (asking) return;
        if (BlastoUI.hasUnsavedChanges() && !await agreed(t("leaveUnsaved"), t("leaveWithoutSaving"))) return;
        return leave();
      }
      // These only change what is on screen. The new view is the feedback.
      const navigation = ["tab", "auth", "help", "citation", "review", "openWorksheet", "clearChat"];
      const leaving = ["tab", "help", "citation", "review", "logout"];
      // Pending and success labels by action or form ID. The kit supplies the default ones.
      const labels = {
        stress: ["stressRunning", "stressReady"],
        worksheet: ["openingWorksheet"],
        shares: ["loading", "sharesLoaded"],
        send: ["sending"],
        delete: ["deletingProject"],
        logout: ["signingOut"],
        auth: ["submitting"],
        waitlist: ["sending", "requestSent"],
        run: ["running"],
        settings: ["saving", "saved"],
        plan: ["saving", "saved"],
        share: ["sharingProject", "projectShared"],
      };
      /** Runs a task with the kit's pending, success and error states on its button. */
      function act(button, name, task, opts = {}) {
        const [pending, success] = labels[name] || [];
        return BlastoUI.runAction(button, async () => {
          try { return await task(); }
          catch (e) { throw problem(errorText(e), e.status); }
        }, {
          ...opts,
          pendingLabel: pending && t(pending),
          successLabel: success && t(success),
          onError(e) {
            opts.onError?.(e);
            // The view was replaced while the task ran, and the inline error went with it.
            if (!button.isConnected) report(e);
          },
        });
      }
      async function click({ action, key: k, reason }) {
        if (action === "help") return navigateHelp(k);
        if (action === "citation") return navigateHelp("docs", k);
        if (action === "clearChat") {
          chat = [];
          storeChat();
          return renderChat();
        }
        if (action === "tab") {
          if (Number(k) === 3) return navigateHelp("docs");
          if (helpTarget()) navigateHelp();
          return page(Number(k));
        }
        if (action === "auth") return auth(k);
        if (action === "review") return page(1, k);
        if (action === "shares") return sharing(k);
        if (action === "logout") {
          switcher.reset();
          const { logout_url } = await api("auth/logout", {});
          auth("login");
          // Blasto Core ends the session in every app and returns here.
          if (logout_url) location.href = logout_url;
          return;
        }
        if (action === "stress") {
          const { opportunity } = await api(
            "opportunities/" + k + "/stress-test",
            {},
          );
          opps[opps.findIndex((o) => o.id === k)] = opportunity;
          changes++;
          if (currentTab === 4) {
            const open = sheets.find((w) => w.id === currentKey), card = $("#opportunity");
            if (card && open?.opportunity_id === k) card.innerHTML = opportunityCard(opportunity);
          } else cards();
          return notice(t("stressReady"));
        }
        if (action === "openWorksheet") return page(4, k);
        if (action === "worksheet") {
          const view = views, plans = await api("worksheets");
          let w = plans.worksheets.find((x) => x.opportunity_id === k);
          if (!w && !canEdit()) throw problem(t("noWorksheet"));
          w ??= (await api("worksheets", { opportunity_id: k })).worksheet;
          // Another view was opened while this one loaded.
          if (view !== views) return;
          sheets = [w, ...plans.worksheets.filter((x) => x.id !== w.id)];
          return page(4, w.id, undefined, opps.some((o) => o.id === k));
        }
        if (action === "delete") {
          await api("opportunities/" + k, undefined, "DELETE");
          opps = opps.filter((o) => o.id !== k);
          const shown = currentTab === 4 && sheets.find((w) => w.id === currentKey);
          sheets = sheets.filter((w) => w.opportunity_id !== k);
          changes++;
          if (shown?.opportunity_id === k) await page(4);
          else cards();
          return notice(t("projectDeleted"));
        }
        if (action === "send") {
          const { sent, bundle, open } = await api(
            "opportunities/" + k + "/send-to-vibe",
            {},
          );
          if (sent) {
            notice(t("sent"));
            // Vibe asks there which repository to use.
            return open && ifMayLeave(() => location.assign(open));
          }
          const a = document.createElement("a");
          a.href = URL.createObjectURL(
            new Blob([JSON.stringify(bundle, null, 2)], {
              type: "application/json",
            }),
          );
          a.download = "blasto-vibe.json";
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 5000);
          notice(t("downloaded"));
        }
      }
      async function save(form) {
        const data = new FormData(form),
          b = Object.fromEntries(data),
          k = form.dataset.key;
        if (form.id === "ask") return ask(b.question);
        if (form.id === "waitlist") {
          try {
            await api("v1/waitlist", { ...b, language: lang });
            form.reset();
            resetTurnstile(form);
            return notice(t("waitlistSent"));
          } catch (e) {
            resetTurnstile(form);
            showLoginError(e);
            return false;
          }
        }
        if (form.id === "auth") {
          const mode = form.dataset.mode;
          try {
            const result = await api("auth/" + mode, { ...b, token: reset });
            if (!result.user) {
              notice(mode === "forgot-password" ? t("checkMail") : t("changed"));
              return auth("login");
            }
            return signedIn(result.user);
          } catch (e) {
            resetTurnstile(form);
            showLoginError(e);
            return false;
          }
        }
        if (form.id === "run") {
          const { run } = await api("research/runs", {
            industry: b.industry,
            persona: b.persona,
            workflow: b.workflow,
            ...answers(data, cap.prompts),
          });
          const ready = run.source === "offline" ? t("offlineReady") : t("coreReady");
          notice(ready);
          await page(1, run.id);
          const count = run.opportunity_ids.length;
          $("#runResult").innerHTML = strip("success", ready,
            (count === 1 ? t("idea") : t("ideas", { count })) + " · " + dateTime(run.created_at) +
            (run.feed_notes || []).map((note) => " · " + note.text).join(""));
          return;
        }
        if (form.id === "settings") {
          await api(
            "settings",
            { email_notifications: data.has("notify") },
            "PATCH",
          );
          notice(t("saved"));
          await page(2);
          return BlastoUI.setFormDirty($("#settings"), "saved");
        }
        if (form.id === "plan") {
          await api(
            "worksheets/" + k,
            answers(data, sheets.find((w) => w.id === k).sections),
            "PATCH",
          );
          notice(t("saved"));
          await page(4, k);
          return BlastoUI.setFormDirty($("#plan"), "saved");
        }
        if (form.id === "share") {
          await api("projects/" + k + "/shares", b);
          notice(t("projectShared"));
          return sharing(k);
        }
      }
      document.onclick = (e) => {
        const button = e.target.closest("[data-action]");
        if (!button) return;
        const data = { ...button.dataset }, { action } = data;
        const run = () => {
          if (!navigation.includes(action)) return act(button, action, () => click(data));
          button.disabled = true;
          return click(data)
            .catch(report)
            .finally(() => (button.disabled = false));
        };
        if (action === "delete") {
          const { title } = opps.find((o) => o.id === data.key);
          return agreed(t("deleteProjectConfirm", { title }), t("deleteProject")).then((yes) => yes && run());
        }
        return leaving.includes(action) ? ifMayLeave(run) : run();
      };
      const keepsEdits = (form) => canEdit() && ["settings", "plan"].includes(form?.id);
      document.oninput = (e) => {
        if (keepsEdits(e.target.form)) BlastoUI.setFormDirty(e.target.form, true);
      };
      document.onsubmit = (e) => {
        e.preventDefault();
        const form = e.target, button = e.submitter || form.querySelector(".form-actions .btn");
        if (form.id === "auth" || form.id === "waitlist")
          return act(button, form.id, async () => {
            if (await save(form) === false) throw problem(loginError);
          }, {
            // The sign-in alert already shows the message, and each try needs a new bot check.
            errorBox: document.createElement("div"),
          });
        const opts = {};
        if (form.id === "run") {
          const status = opts.statusStrip = $("#runStatus .status-strip") ||
            BlastoUI.statusStrip.create($("#runStatus"), {});
          opts.onError = () => (status.hidden = true);
        }
        return act(button, form.id, async () => {
          if (opts.statusStrip) {
            opts.statusStrip.hidden = false;
            BlastoUI.statusStrip.update(opts.statusStrip, {
              kind: "info", label: t("running"), progress: true, summary: form.elements.workflow.value,
            });
          }
          const edits = keepsEdits(form);
          if (edits) BlastoUI.setFormDirty(form, "saving");
          try { return await save(form); }
          catch (e) {
            if (edits && form.isConnected) BlastoUI.setFormDirty(form, "error");
            throw e;
          }
        }, opts);
      };
      async function init() {
        if (reset) return auth("reset-password");
        let start;
        try {
          start = await api("bootstrap");
        } catch (e) {
          auth(e.setup_required ? "setup" : "login");
          // Signed out is a normal start. Anything else needs an explanation.
          if (e.status !== 401) showLoginError(e);
          return;
        }
        await signedIn(start.user, start);
      }
      init().catch((error) => {
        if (!user) {
          if (!authMode) auth("login");
          return showLoginError(error);
        }
        report(error);
      });
`;

const font = (name: keyof typeof ui.fonts) => Uint8Array.from(atob(ui.fonts[name]), char => char.charCodeAt(0));
/** Files that a browser may keep, by name. blasto/delivery.blasto lists the same names. */
export const pageFiles = {
  "app.css": ui.fontCss + "\n" + ui.css + "\n" + style + memoryStyle + quickJumpStyle,
  "kit.js": ui.js, "app.js": appScript,
  "fonts/geist-mono.woff2": font("geist-mono.woff2"), "fonts/geist.woff2": font("geist.woff2"), "fonts/outfit.woff2": font("outfit.woff2"),
};
export type PageFile = keyof typeof pageFiles;

export function billing(lang: Language, renewUrl: string, nonce: string, preferred?: Language, signedIn = false, switcherPayload: unknown = null) {
  const labels = (language: Language) => Object.fromEntries(["title", "billing.lock", "billing.renew", "logout", "menu", "closeMenu",
    "switcher_aria_label", "switcher_desc_command_center", "switcher_desc_core", "switcher_desc_vibe", "switcher_desc_pulse",
    "switcher_desc_bots", "switcher_desc_admin"].map(key => [key, translate(language, key)]));
  const copy = JSON.stringify({ en: labels("en"), es: labels("es") }).replaceAll("<", "\\u003c");
  const payload = JSON.stringify(switcherPayload).replaceAll("<", "\\u003c");
  const t = (key: string) => translate(lang, key);
  return `<!doctype html>
<html lang="${lang}" dir="ltr" data-module="pulse" data-blasto-module="pulse">
<head>
${ui.head.replace("<script>", `<script nonce="${nonce}">`)}
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${t("title")}</title>
<link rel="icon" type="image/svg+xml" href="/repo-icons/pulse.svg">
<style>${ui.css}</style>
<style>
body { margin: 0; }
${headerStyle}
main { max-width: 32rem; margin: 18vh auto; padding: 0 16px; }
h1 { margin: 0 0 14px; }
p { margin: 0 0 20px; }
</style>
</head>
<body>
    ${topbar(t, "", signedIn)}
<main><div class="card"><h1 class="page-title">Blasto Pulse</h1><p data-text="billing.lock">${t("billing.lock")}</p>
<a class="btn btn-primary" data-text="billing.renew" href="${renewUrl.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}">${t("billing.renew")}</a></div></main>
    ${navSheet(t)}
<script nonce="${nonce}">
${ui.js}
</script>
<script nonce="${nonce}">
  const root = document.documentElement;
  const normalize = ${normalizeLanguage};
  const language = ${JSON.stringify(preferred ?? null)} || normalize(localStorage.locale) || root.lang;
  const labels = ${copy}[language];
  const t = (key) => labels[key];
  const listApps = ${switcherList};
  root.lang = language;
  document.title = t("title");
  for (const node of document.querySelectorAll("[data-text]")) node.textContent = t(node.dataset.text);
  for (const node of document.querySelectorAll("[data-label]")) node.ariaLabel = t(node.dataset.label);
  BlastoUI.initNavSheet();
  BlastoUI.initAppSwitcher({ apps: listApps(${payload}?.entitled_apps), currentApp: "pulse", lang: language });
  const logout = document.querySelector("#logout");
  logout.textContent = t("logout");
  logout.onclick = async () => {
    const response = await fetch("/api/auth/logout", { method: "POST" });
    if (!response.ok) return;
    const data = await response.json().catch(() => ({}));
    location.href = data.logout_url || "/";
  };
</script>
</body>
</html>`;
}

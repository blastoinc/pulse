import { switcherStyle, switcherUI } from "./ui.switcher.ts";
import { style } from "./ui.style.ts";
import { trustUI } from "./ui.trust.ts";
// Generated from src/blasto-ui by scripts/sync-ui.js.
import ui from "./blasto-ui.json" with { type: "json" };
import { catalogs, messageFor, translate } from "./i18n/catalog.ts";
import type { Language } from "./i18n/languages.ts";
import { normalizeLanguage } from "./ui.locale.ts";
import { INTL_LOCALES } from "./i18n/locale-format.ts";
import { formatLocalized } from "./i18n/datetime.ts";

export function html(lang: Language, preferred?: Language, ssoLogin = "", ssoError = "", turnstileSiteKey = "", switcherPayload: unknown = null) {
  const t = (key: string) => translate(lang, key);
  // Fetch article text through the authenticated endpoint only.
  const uiCatalogs = JSON.stringify(catalogs, (key, value) =>
    key.startsWith("doc.") ? undefined : value,
  ).replaceAll("<", "\\u003c");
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
    <style>${ui.css}</style>
    <style>
      ${style}
      ${switcherStyle}
    </style>
  </head>
  <body>
    <header class="blasto-topbar">
      <div id="switcher"><button type="button" class="app-grid" aria-haspopup="menu" aria-expanded="false" aria-label="${t("switcher_aria_label")}"><svg class="grid" viewBox="0 0 18 18" aria-hidden="true"><circle cx="3" cy="3" r="1.6" fill="currentColor"/><circle cx="9" cy="3" r="1.6" fill="currentColor"/><circle cx="15" cy="3" r="1.6" fill="currentColor"/><circle cx="3" cy="9" r="1.6" fill="currentColor"/><circle cx="9" cy="9" r="1.6" fill="currentColor"/><circle cx="15" cy="9" r="1.6" fill="currentColor"/><circle cx="3" cy="15" r="1.6" fill="currentColor"/><circle cx="9" cy="15" r="1.6" fill="currentColor"/><circle cx="15" cy="15" r="1.6" fill="currentColor"/></svg></button></div>
      <div id="switcher-status" role="status"></div>
      <div class="blasto-topbar-nav">
        <span id="pageTitle" class="topbar-title"></span>
        <select id="language" aria-label="${t("language")}">${languages}</select>
        <button id="theme" type="button" class="icon-btn" popovertarget="appearance" data-label="appearance" aria-label="${t("appearance")}">◐</button>
        <button id="menu" type="button" class="icon-btn" aria-controls="navSheet" aria-expanded="false" data-label="menu" aria-label="${t("menu")}">☰</button>
      </div>
      <div id="logoutError" class="action-error" role="alert" hidden></div>
      <button id="logout" type="button" data-action="logout" class="btn btn-secondary" hidden>${t("logout")}</button>
    </header>
    <div id="appearance" popover>
      <span class="eyebrow" data-text="appearance">${t("appearance")}</span>
      ${themeControl}
    </div>
    <nav class="wrap" data-label="pages" aria-label="${t("pages")}"></nav>
    <main></main>
    <footer>${t("footer")}</footer>
    <div class="blasto-nav-backdrop" hidden></div>
    <div id="navSheet" class="blasto-nav-sheet" data-label="menu" aria-label="${t("menu")}" hidden>
      <div class="sheet-head"><span data-text="menu">${t("menu")}</span><button type="button" class="icon-btn" data-blasto-nav-close data-label="closeMenu" aria-label="${t("closeMenu")}">✕</button></div>
      <div id="sheetApps" class="sheet-section"></div>
      <div id="sheetPages" class="sheet-section"></div>
      <div class="sheet-section">
        <span class="eyebrow" data-text="appearance">${t("appearance")}</span>
        ${themeControl}
        <label><span data-text="language">${t("language")}</span><select id="sheetLanguage">${languages}</select></label>
      </div>
      <div id="sheetAccount" class="sheet-section"></div>
    </div>
    <script>
${ui.js}
    </script>
    <script>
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
      const device = globalThis.navigator;
      let lang =
        ${JSON.stringify(preferred ?? null)} ||
        normalize(localStorage.locale) ||
        [...(device?.languages || []), device?.language]
          .map(normalize)
          .find(Boolean) ||
        "${lang}";
      const messageFor = ${messageFor};
      const t = (key, vars) => messageFor(catalogs[lang], key, vars);
      const dateTime = (value) => formatLocalized(value, locales[lang]);
      const initialSwitcher = ${JSON.stringify(switcherPayload).replaceAll("<", "\\u003c")};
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
      const ssoLogin = ${JSON.stringify(ssoLogin)}, ssoError = ${JSON.stringify(ssoError)};
      const turnstileSiteKey = ${JSON.stringify(turnstileSiteKey)};
      let turnstileLoading;
      if (ssoError) history.replaceState(null, "", "/");
      let currentTab, currentKey, authMode, pendingLanguage, sharedProject, setupDatabase;
      let loginError = ssoError ? t(ssoError) : "", loginErrorKey = ssoError || "";
      $("#language").onchange = async (event) => {
        lang = localStorage.locale = normalize(event.target.value);
        syncLanguage();
        // Keep unsaved form values while replacing translated markup.
        const controls = () => [
          ...(main.querySelectorAll?.("input, select, textarea") ?? []),
        ];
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
            if (project && currentTab === 3) await sharing(project);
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
          if (field.name === "lease_token") return;
          if (field.id === "helpCategory" || field.name === "question") return;
          if (field.type === "checkbox") field.checked = old.checked;
          else field.value = old.value;
        });
        if (unsaved) {
          for (const id of ["#settings", "#plan", "#feeds", "#feedsValidate", "#feedsSheet"]) {
            const form = $(id);
            if (form) BlastoUI.setFormDirty(form, true);
          }
        }
        if (user && currentTab === 1) cards();
        if (user && currentTab === 4) $('#helpPanel input')?.oninput?.();
      };
      $("#sheetLanguage").onchange = (event) => $("#language").onchange(event);
      async function saveLanguage() {
        try {
          await api("settings", { preferred_language: lang }, "PATCH");
        } catch (e) {
          report(e);
        }
      }
      async function signedIn(account) {
        loginError = "";
        loginErrorKey = "";
        user = account;
        $("#logout").hidden = false;
        switcher.reset(account);
        if (pendingLanguage) {
          await saveLanguage();
          pendingLanguage = null;
        } else if (user.preferred_language) {
          lang = user.preferred_language;
          syncLanguage();
        }
        loadChat();
        const target = helpTarget();
        discoverTrust();
        loadTheme();
        return target ? page(4, target) : page(0);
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
      const sourceIds = ["hacker_news", "reddit", "github", "app_store"];
      const feedPrefs = (s = {}) => ({
        external_sources_enabled: !!s.external_sources_enabled,
        external_sources: Object.fromEntries(sourceIds.map((id) => [id, !!s.external_sources?.[id]])),
      });
      const feedForm = (s, id) => {
        const prefs = feedPrefs(s);
        return '<form id="' + id + '"><h2>' + t("publicSources") + "</h2><p>" + t("publicSourcesHint") + "</p>" +
          check("external_sources_enabled", "yes", prefs.external_sources_enabled, t("enablePublicSources")) +
          "<fieldset><legend>" + t("publicSources") + "</legend>" +
          sourceIds.map((name) => check(name, name, prefs.external_sources[name], t(name))).join("") +
          "</fieldset><p class=\"feed-status\">" + (prefs.external_sources_enabled ? t("publicSourcesOn") : t("publicSourcesOff")) + "</p>" +
          (canEdit() ? submit(t("saveSources")) : "<p>" + t("readOnly") + "</p>") + "</form>";
      };
      const paintFeedForm = (form, settings) => {
        if (!form) return;
        const prefs = feedPrefs(settings);
        for (const box of form.querySelectorAll?.("input[type=checkbox]") ?? []) {
          if (box.name === "external_sources_enabled") box.checked = prefs.external_sources_enabled;
          else if (sourceIds.includes(box.name)) box.checked = !!prefs.external_sources[box.name];
        }
        const status = form.querySelector?.(".feed-status");
        if (status) status.textContent = prefs.external_sources_enabled ? t("publicSourcesOn") : t("publicSourcesOff");
      };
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
      const tabs = () => [
        t("discover"),
        t("opportunities"),
        t("worksheets"),
        t("settings"),
        t("helpTitle"),
        ...(trustFlags ? [t("trust.health")] : []),
      ];
      let cap,
        user,
        opps = [],
        sheets = [],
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
        const response = await fetch("/api/" + path, {
          method,
          headers: {
            "Accept-Language": lang,
            "Content-Type": "application/json",
            ...(user && (path === "help/ask" || path === "settings" || path === "profile/theme" || path.startsWith("trust/"))
              ? { "X-Pulse-User": user.id } : {}),
          },
          body: data ? JSON.stringify(data) : undefined,
        });
        if (download && response.ok) return response.blob();
        const result = await response.json();
        if (!response.ok) {
          if (response.status === 402 && result.code === "LICENSE_SUSPENDED") { switcher.reset(); location.reload(); }
          if (response.status === 401 && !result.code && !path.startsWith("auth/")) auth("login");
          throw Object.assign(new Error(result.error), result, { status: response.status });
        }
        return result;
      }
      ${trustUI}
      function databaseChoice(database) {
        const name = (id) => human("database." + id);
        return "<h2>" + t("databaseTitle") + "</h2><p>" + t("databaseCurrent") + " · " +
          name(database.backend) + "</p>" +
          database.options.map((o) =>
            "<p><b>" + name(o.id) + (o.recommended ? " (" + t("recommended") + ")" : "") +
            "</b><br>" + name(o.id + ".hint") + "</p>",
          ).join("") +
          "<p>" + t("databaseNotice") + "</p>";
      }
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
        leaveHealth();
        trustFlags = null;
        switcher.reset();
        user = null;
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
        $("#pageTitle").textContent = names[mode];
        main.innerHTML =
          '<article class="card login"><small>Blasto Pulse</small><h1>' +
          names[mode] +
          "</h1><p>" +
          t("intro") +
          "</p>" +
          loginAlertMarkup() +
          (ssoLogin
            ? '<a class="btn btn-primary" href="' + ssoLogin + '">' + t("ssoLogin") + "</a></article>"
            : localAuth(mode, names, creating));
        mountTurnstile();
        revealLoginAlert();
      }
      function localAuth(mode, names, creating) {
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
          (mode === "setup" && setupDatabase
            ? "<section>" + databaseChoice(setupDatabase) + "</section>" : "") +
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
          '<hr><div class="action-group">' +
          (mode === "login"
            ? btn(t("register"), "auth", "register") +
              btn(t("forgot"), "auth", "forgot-password")
            : mode === "setup"
              ? ""
              : btn(t("login"), "auth", "login")) +
          "</div></article>";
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
          const target = helpTarget();
          if (user && target && mayLeave()) return page(4, target).catch(report);
        });
      }
      function navigateHelp(view, article) {
        if (typeof history !== "undefined") {
          const url = new URL(location.href);
          url.searchParams.delete("help");
          url.hash = view ? "help/" + view : "";
          history.replaceState(null, "", url);
        }
        if (view) return page(4, view, article);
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
            '</p></summary><div class="helpText">' + esc(doc.body) +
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
            '</small><div class="helpText">' + esc(m.content) +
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
        if (currentTab === 4 && currentKey === "assistant") {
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
          .map((name, i) =>
            '<button type="button" class="nav-item" data-action="tab" data-key="' + i + '"' +
            (currentTab === i ? ' aria-current="page"' : "") + ">" + esc(name) + "</button>")
          .join("");
        $("#pageTitle").textContent = names[currentTab] ?? "";
        $("#sheetAccount").innerHTML = "<p>" + esc(user.email) + "</p>" + btn(t("logout"), "logout");
      }
      async function page(tab, key, article) {
        const previousHealth = health;
        leaveHealth();
        main.oninput = null;
        sharedProject = null;
        currentTab = tab;
        currentKey = key;
        renderNav();
        main.innerHTML = '<p role="status">' + t("loading") + "</p>";
        scrollTo(0, 0);
        if (tab === 4) return helpView(key, article);
        if (tab === 5) return healthView(previousHealth);
        if (tab === 0) {
          const { runs } = await api("research/runs");
          const { settings: discoverSettings } = await api("settings");
          if (currentTab !== tab) return;
          main.innerHTML =
            "<small>" +
            t("discovery") +
            "</small><h1>" +
            t("friction") +
            "</h1><p>" +
            t("start") +
            "</p>" + feedForm(discoverSettings, "feeds") +
            '<div class="grid"><article class="card">' +
            (canEdit() ? '<form id="run"><h2>' +
            t("newRun") +
            '</h2><div class="fields">' +
            field(t("industry"), "industry", t("health")) +
            field(t("persona"), "persona", t("manager")) +
            "</div>" +
            longField(t("workflow"), "workflow", t("referrals")) +
            "<fieldset><legend>" +
            t("lenses") +
            "</legend>" +
            cap.lenses.map((l) => check("lenses", l, true)).join("") +
            "</fieldset><label>" +
            t("model") +
            '<select name="model">' +
            cap.models.map((x) => option(x, t(x))).join("") +
            "</select></label><hr><h2>" +
            t("questions") +
            "</h2>" +
            questions(cap.prompts) +
            submit(t("run")) +
            '<div id="runStatus"></div></form>' : "<p>" + t("readOnly") + "</p>") +
            '</article><div><aside class="card"><small>' +
            t("history") +
            "</small><h2>" +
            t("recent") +
            "</h2>" +
            (runs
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
              .join("") || "<p>" + t("noRuns") + "</p>") +
            '</aside><aside class="card"><h2>' +
            t("scoreGuide") +
            "</h2><p>" +
            t("weights") +
            "</p></aside></div></div>";
          return;
        }
        opps = (await api("opportunities")).opportunities;
        if (currentTab !== tab) return;
        if (tab === 1) {
          const { runs } = await api("research/runs");
          if (currentTab !== tab) return;
          const { settings: validateSettings } = await api("settings");
          if (currentTab !== tab) return;
          main.innerHTML =
            "<small>" +
            t("ranked") +
            "</small><h1>" +
            t("opportunities") +
            '</h1><div id="runResult"></div><div class="fields">' +
            field(t("search"), "search", t("searchHint"), "search", "", true) +
            "<label>" +
            t("minimum") +
            '<select id="min">' +
            [0, 60, 75, 85, 90].map((x) => option(x, x)).join("") +
            "</select></label><label>" +
            t("research") +
            '<select id="source">' +
            option("", t("allRuns")) +
            runs
              .map((r) => option(r.id, r.workflow, key === r.id))
              .join("") +
            '</select></label></div>' + feedForm(validateSettings, "feedsValidate") +
            '<div id="cards"></div>';
          main.oninput = cards;
          cards();
          return;
        }
        if (tab === 2) {
          sheets = (await api("worksheets")).worksheets;
          const { settings: sheetSettings } = await api("settings");
          if (currentTab !== tab) return;
          const w = sheets.find((x) => x.id === key) ?? sheets[0];
          main.innerHTML =
            "<small>" +
            t("planning") +
            "</small><h1>" +
            t("worksheets") +
            "</h1>" + feedForm(sheetSettings, "feedsSheet") +
            (w
              ? '<div class="grid"><article class="card"><label>' +
                t("opportunity") +
                '<select id="sheet">' +
                sheets
                  .map((x) =>
                    option(
                      x.id,
                      opps.find((o) => o.id === x.opportunity_id)?.title,
                      x.id === w.id,
                    ),
                  )
                  .join("") +
                '</select></label><form id="plan" data-key="' +
                w.id +
                '">' +
                questions(w.sections, w) +
                (canEdit() ? submit(t("savePlan")) : "") +
                '</form></article><aside class="card"><h2>' +
                t("complete", { percent: w.completion_pct }) +
                '</h2><progress max="100" value="' +
                w.completion_pct +
                '"></progress><p>' +
                t("confirm") +
                "</p><h2>" + t("publicWeb") + "</h2><p>" + t("publicWebHint") + "</p>" +
                citationList(opps.find((o) => o.id === w.opportunity_id)?.citations) +
                "<h2>" + t("manualEvidence") + "</h2><p>" +
                ["Interviews", "Support tickets", "Time logs", "Paid pilots"].map((name) => t(name)).join(" · ") +
                "</p>" +
                w.sections
                  .map(
                    (s) =>
                      '<p><a href="#sec-' + s.id + '">' + human(s.label) + "</a></p>",
                  )
                  .join("") +
                '<a class="btn btn-secondary" href="/api/worksheets/' +
                w.id +
                '/export">' +
                t("export") +
                "</a></aside></div>"
              : '<article class="card">' +
                t("open") +
                " " +
                btn(t("opportunities"), "tab", 1) +
                "</article>");
          if (w) $("#sheet").onchange = (e) => {
            if (mayLeave()) return page(2, e.target.value).catch(report);
            e.target.value = w.id;
          };
          return;
        }
        const { settings: s } = await api("settings"),
          { license, checklist, database } = await api("setup/walkthrough");
        const recovery = user.role === "owner" ? await recoveryCard() : "";
        if (currentTab !== tab) return;
        const labels = {
          owner: t("owner"),
          core: t("coreName"),
          vibe: t("vibeName"),
          email: t("mailName"),
          license: t("license"),
        };
        main.innerHTML =
          "<small>" +
          esc(user.email) +
          "</small><h1>" +
          t("settings") +
          "</h1>" +
          recovery +
          '<article class="card"><h2>' + t("appearance") + "</h2><p>" + t("appearanceHint") +
          "</p>" + themeControl() + "</article>" +
          (trustFlags ? btn(t("trust.health"), "tab", 5) : "") +
          '<div class="grid"><div><article class="card"><h2>' +
          t("connections") +
          '</h2><form id="settings">' +
          field(t("coreUrl"), "core_url", t("offlineHint"), "url", s.core_url, true) +
          '<label>' + t("helpToken") + '<input type="password" autocomplete="off" name="core_token" placeholder="' +
          esc(s.help_connected ? t("helpSaved") : t("helpOptional")) + '"></label>' +
          (s.help_connected ? check("disconnect", "yes", false, t("helpDisconnect")) : "") +
          field(t("trust.monitor"), "trust_bot_id", "", "text", s.trust_bot_id, true) +
          "<p>" + t("trust.monitorHint") + "</p>" +
          field(t("vibeUrl"), "vibe_url", t("download"), "url", s.vibe_url, true) +
          check("notify", "notify", s.email_notifications) +
          "<hr><h2>" + t("publicSources") + "</h2><p>" + t("publicSourcesHint") + "</p>" +
          check("external_sources_enabled", "yes", !!s.external_sources_enabled, t("enablePublicSources")) +
          sourceIds.map((name) => check(name, name, !!s.external_sources?.[name], t(name))).join("") +
          "<p>" + (s.external_sources_enabled ? t("publicSourcesOn") : t("publicSourcesOff")) + "</p>" +
          "<p>" +
          t("memory") +
          "</p>" +
          (canEdit() ? submit(t("save")) : "<p>" + t("readOnly") + "</p>") +
          '</form></article><article class="card"><h2>' +
          t("sharing") +
          "</h2>" +
          opps
            .map((o) =>
              o.workspace_id === user.workspace_id
                ? "<p>" + (canEdit() ? btn(o.title, "shares", o.id) : esc(o.title)) + "</p>"
                : "<p>" + t("shared") + " · " + esc(o.title) + "</p>",
            )
            .join("") +
          '<div id="sharing"></div></article></div><aside class="card"><h2>' +
          t("setup") +
          "</h2>" +
          Object.entries(checklist)
            .map(([k, v]) => "<p>" + (v ? "✓ " : "○ ") + labels[k] + "</p>")
            .join("") +
          "<hr>" +
          databaseChoice(database) +
          "<hr><b>" +
          t("license") +
          " · " +
          human(license.status) +
          "</b><p>" +
          dateTime(license.expires_at) +
          "</p>" +
          btn(t("logout"), "logout") +
          "</aside></div>";
        BlastoUI.syncThemeControls();
      }
      async function recoveryCard() {
        const status = await api("migrations/status");
        const { snapshots } = await api("recovery/snapshots");
        const watch = status.watchdog;
        const options = snapshots.map((s) => {
          const before = /^Before schema ([0-9]+)$/.exec(s.label);
          const label = before
            ? t("beforeSchema", { version: before[1] })
            : s.label === "Manual snapshot" ? t("manualSnapshot") : s.label;
          return '<option value="' + esc(s.id) + '"' + (s.is_last_known_good ? " selected" : "") + ">" +
            (s.is_last_known_good ? t("lastGood") + " · " : "") + esc(label) +
            (s.schema_only ? " (" + t("schemaOnly") + ")" : "") + " · v" +
            s.schema_version + " · " + esc(dateTime(s.created_at)) + "</option>";
        });
        const kind = { healthy: "success", running: "info" }[status.recovery_status] || "warning";
        return '<article class="card"><h2>' + t("recoveryTitle") + "</h2>" +
          strip(kind, human("recovery." + status.recovery_status), [
            t("schemaVersion", { version: status.schema_version }),
            t("migrations") + " · " + human("migration." + status.migration_status),
            t("watchdog", { crashes: watch.crashes, threshold: watch.threshold }),
          ].join(" · ")) +
          (options.length
            ? "<p><label>" + t("snapshots", { count: options.length }) +
              '<select id="snapshot">' + options.join("") + "</select></label></p>"
            : "<p>" + t("noSnapshots") + "</p>") +
          '<div class="action-group">' +
          (status.safe_mode ? "" : btn(t("createSnapshot"), "snapshot", "", true)) +
          btn(t("runMigrations"), "migrate") +
          (options.length ? btn(t("rollback"), "rollback", "", "danger") : "") +
          "</div><p>" + t("rollbackWarning") + "</p></article>";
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
                o.score.pulse_score >= Number($("#min").value) &&
                [o.title, o.problem, o.target_customer, ...o.tags]
                  .join(" ")
                  .toLowerCase()
                  .includes(q),
            )
            .map(
              (o) =>
                '<article class="card"><div class="row"><h2>' +
                esc(o.title) +
                '</h2><span class="score">' +
                o.score.pulse_score +
                "<small> / 100</small></span></div><p>" +
                esc(o.problem) +
                "</p>" +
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
                [...o.evidence, ...o.mvp_scope]
                  .map((x) => "<p>" + esc(x) + "</p>")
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
                            .map((x) => "<p>" + esc(x) + "</p>")
                            .join(""),
                      )
                      .join("") +
                    "<h3>" + t("publicWeb") + "</h3>" +
                    citationList(o.stress_test.citations || o.citations) +
                    "</aside>"
                  : "") +
                (canEdit()
                  ? '<div class="action-group">' +
                    btn(t("stress"), "stress", o.id) +
                    btn(t("worksheet"), "worksheet", o.id) +
                    (o.workspace_id === user.workspace_id
                      ? btn(t("send"), "send", o.id, true)
                      : "") +
                    "</div>"
                  : "") +
                "</article>",
            )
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
      const mayLeave = () => !BlastoUI.hasUnsavedChanges() || confirm(t("leaveUnsaved"));
      // These only change what is on screen. The new view is the feedback.
      const navigation = ["tab", "auth", "help", "citation", "review", "clearChat"];
      const leaving = ["tab", "help", "citation", "review", "logout", "snapshot", "migrate", "rollback"];
      // Pending and success labels by action or form ID. The kit supplies the default ones.
      const labels = {
        snapshot: ["creatingSnapshot", "snapshotCreated"],
        migrate: ["runningMigrations", "migrationsComplete"],
        rollback: ["restoringSnapshot", "snapshotRestored"],
        stress: ["stressRunning", "stressReady"],
        worksheet: ["openingWorksheet"],
        shares: ["loading", "sharesLoaded"],
        send: ["sending"],
        logout: ["signingOut"],
        auth: ["submitting"],
        waitlist: ["sending", "requestSent"],
        run: ["running"],
        feeds: ["saving", "saved"],
        feedsValidate: ["saving", "saved"],
        feedsSheet: ["saving", "saved"],
        settings: ["saving", "saved"],
        plan: ["saving", "saved"],
        share: ["sharingProject", "projectShared"],
        "trust-check": ["checking", "checked"],
        "trust-search": ["searching"],
        "trust-preview": ["checking", "checked"],
        "trust.csv": ["preparing", "exported"],
        "trust.json": ["preparing", "exported"],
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
        if (action.startsWith("trust.")) return trustClick(action.slice(6), k, reason);
        if (action === "help") return navigateHelp(k);
        if (action === "citation") return navigateHelp("docs", k);
        if (action === "clearChat") {
          chat = [];
          storeChat();
          return renderChat();
        }
        if (action === "tab") {
          if (Number(k) === 4) return navigateHelp("docs");
          if (helpTarget()) navigateHelp();
          return page(Number(k));
        }
        if (action === "auth") return auth(k);
        if (action === "review") return page(1, k);
        if (action === "shares") return sharing(k);
        if (["snapshot","migrate","rollback"].includes(action)) {
          if (action === "snapshot") await api("recovery/snapshots",{});
          if (action === "migrate") {
            try {
              await api("migrations/run", {});
            } catch (error) {
              await page(3);
              throw error;
            }
          }
          if (action === "rollback") await api("recovery/rollback",{snapshot_id:$("#snapshot").value});
          await page(3);
          return notice({
            snapshot: t("snapshotCreated"),
            migrate: t("migrationsComplete"),
            rollback: t("snapshotRestored"),
          }[action]);
        }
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
          cards();
          return notice(t("stressReady"));
        }
        if (action === "worksheet") {
          const existing = (await api("worksheets")).worksheets.find(
            (w) => w.opportunity_id === k,
          );
          return page(
            2,
            (existing ?? (await api("worksheets", { opportunity_id: k })).worksheet)
              .id,
          );
        }
        if (action === "send") {
          const { sent, bundle } = await api(
            "opportunities/" + k + "/send-to-vibe",
            {},
          );
          if (sent) return notice(t("sent"));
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
        if (form.id.startsWith("trust-")) return trustSubmit(form, b);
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
            model: b.model,
            lenses: data.getAll("lenses"),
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
        if (form.id === "feeds" || form.id === "feedsValidate" || form.id === "feedsSheet") {
          const { settings } = await api("settings", {
            external_sources_enabled: data.has("external_sources_enabled"),
            external_sources: Object.fromEntries(sourceIds.map((name) => [name, data.has(name)])),
          }, "PATCH");
          notice(t("saved"));
          paintFeedForm(form, settings);
          return BlastoUI.setFormDirty(form, "saved");
        }
        if (form.id === "settings") {
          await api(
            "settings",
            {
              core_url: b.core_url,
              core_token: data.has("disconnect") ? "" : b.core_token || undefined,
              trust_bot_id: b.trust_bot_id,
              vibe_url: b.vibe_url,
              email_notifications: data.has("notify"),
              external_sources_enabled: data.has("external_sources_enabled"),
              external_sources: Object.fromEntries(sourceIds.map((name) => [name, data.has(name)])),
            },
            "PATCH",
          );
          await discoverTrust();
          notice(t("saved"));
          await page(3);
          return BlastoUI.setFormDirty($("#settings"), "saved");
        }
        if (form.id === "plan") {
          await api(
            "worksheets/" + k,
            answers(data, sheets.find((w) => w.id === k).sections),
            "PATCH",
          );
          notice(t("saved"));
          await page(2, k);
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
        if (leaving.includes(action) && !mayLeave()) return;
        if (action === "trust.reset" || action === "trust.resume") {
          data.reason = prompt(t("trust.reason"))?.trim();
          if (!data.reason) return;
        }
        if (!navigation.includes(action)) return act(button, action, () => click(data));
        button.disabled = true;
        click(data)
          .catch(report)
          .finally(() => (button.disabled = false));
      };
      const keepsEdits = (form) => canEdit() && ["settings", "plan", "feeds", "feedsValidate", "feedsSheet"].includes(form?.id);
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
        if (form.id === "trust-preview" && form.elements.lease_token?.value)
          // The lease token is never kept, so a retry could not repeat this request.
          opts.onError = () => form.querySelector(".action-error-actions .link-btn")?.remove();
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
        cap = (await api("capabilities")).capabilities;
        if (reset) return auth("reset-password");
        try {
          user = (await api("auth/me")).user;
        } catch (e) {
          setupDatabase = e.database;
          return auth(e.setup_required ? "setup" : "login");
        }
        await signedIn(user);
      }
      init().catch((error) => {
        if (!user) {
          if (!authMode) auth("login");
          return showLoginError(error);
        }
        report(error);
      });
    </script>
  </body>
</html>
`;
}

export function billing(lang: Language, renewUrl: string, nonce: string, preferred?: Language, signedIn = false, switcherPayload: unknown = null) {
  const labels = (language: Language) => ["title", "billing.lock", "billing.renew", "logout", "switcher_aria_label", "switcher_menu_label",
    "switcher_desc_command_center", "switcher_desc_core", "switcher_desc_vibe", "switcher_desc_pulse", "switcher_desc_bots", "switcher_desc_admin"]
    .map(key => translate(language, key));
  const copy = JSON.stringify({ en: labels("en"), es: labels("es") }).replaceAll("<", "\\u003c");
  const payload = JSON.stringify(switcherPayload).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="${lang}" dir="ltr" data-module="pulse" data-blasto-module="pulse">
<head>
${ui.head.replace("<script>", `<script nonce="${nonce}">`)}
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${translate(lang, "title")}</title>
<style>${ui.css}</style>
<style>
:root { --blasto-topbar-h: 56px; }
body { margin: 0; }
.blasto-topbar-nav { display: flex; align-items: center; flex: 1 1 auto; min-width: 0; }
#logout { margin-left: auto; padding-inline: 10px; }
${switcherStyle}
main { max-width: 32rem; margin: 18vh auto; padding: 0 16px; }
h1 { margin: 0 0 14px; }
p { margin: 0 0 20px; }
</style>
</head>
<body>
<header class="blasto-topbar">
  <div id="switcher"><button type="button" class="app-grid" aria-haspopup="menu" aria-expanded="false" aria-controls="blasto-app-switcher-menu" aria-label="${translate(lang, "switcher_aria_label")}"><svg class="grid" viewBox="0 0 18 18" aria-hidden="true"><circle cx="3" cy="3" r="1.6" fill="currentColor"/><circle cx="9" cy="3" r="1.6" fill="currentColor"/><circle cx="15" cy="3" r="1.6" fill="currentColor"/><circle cx="3" cy="9" r="1.6" fill="currentColor"/><circle cx="9" cy="9" r="1.6" fill="currentColor"/><circle cx="15" cy="9" r="1.6" fill="currentColor"/><circle cx="3" cy="15" r="1.6" fill="currentColor"/><circle cx="9" cy="15" r="1.6" fill="currentColor"/><circle cx="15" cy="15" r="1.6" fill="currentColor"/></svg></button></div>
  <div class="blasto-topbar-nav"></div>
  <button id="logout" type="button" class="btn btn-secondary"${signedIn ? "" : " hidden"}>${translate(lang, "logout")}</button>
</header>
<main><div class="card"><h1 class="page-title">Blasto Pulse</h1><p>${translate(lang, "billing.lock")}</p>
<a class="btn btn-primary" href="${renewUrl.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}">${translate(lang, "billing.renew")}</a></div></main>
<script nonce="${nonce}">
  const root = document.documentElement;
  const normalize = ${normalizeLanguage};
  const language = ${JSON.stringify(preferred ?? null)} || normalize(localStorage.locale) || root.lang;
  const labels = ${copy}[language];
  const switcher = ${payload};
  root.lang = language;
  document.title = labels[0];
  document.querySelector("p").textContent = labels[1];
  document.querySelector("a").textContent = labels[2];
  const logout = document.querySelector("#logout");
  logout.textContent = labels[3];
  const trigger = document.querySelector("#switcher .app-grid");
  trigger.setAttribute("aria-label", labels[4]);
  const apps = switcher?.entitled_apps ?? [];
  const menu = document.createElement("div");
  menu.className = "popup panel";
  menu.hidden = true;
  menu.innerHTML = '<div class="label"></div><div id="blasto-app-switcher-menu" role="menu"></div>';
  menu.querySelector(".label").textContent = labels[5];
  menu.querySelector("[role=menu]").setAttribute("aria-label", labels[5]);
  document.querySelector("#switcher").appendChild(menu);
  const rows = menu.querySelector("[role=menu]");
  const desc = { "command-center": labels[6], core: labels[7], vibe: labels[8], pulse: labels[9], bots: labels[10], admin: labels[11] };
  rows.innerHTML = apps.map(app => '<button type="button" class="app" role="menuitem"' +
    (app.id === "pulse" ? ' aria-current="page"' : "") + '><img src="/repo-icons/' + app.id + '.svg" width="20" height="20" alt="">' +
    '<span class="copy"><span>' + app.name + "</span><small>" + (desc[app.id] || "") + "</small></span></button>").join("");
  function close() { menu.hidden = true; trigger.setAttribute("aria-expanded", "false"); }
  trigger.onclick = () => {
    menu.hidden = !menu.hidden;
    trigger.setAttribute("aria-expanded", String(!menu.hidden));
    if (!menu.hidden) rows.children[0]?.focus();
  };
  Array.from(rows.children).forEach((row, i) => {
    row.onclick = () => { close(); if (apps[i].id !== "pulse") location.assign(apps[i].web_url); };
  });
  document.addEventListener("keydown", event => { if (event.key === "Escape") close(); });
  document.addEventListener("click", event => { if (!document.querySelector("#switcher").contains(event.target)) close(); });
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

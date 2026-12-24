import { trustUI } from "./ui.trust.ts";
import { catalogs, messageFor, translate } from "./i18n/catalog.ts";
import { normalizeLanguage, type Language } from "./i18n/languages.ts";
import { INTL_LOCALES } from "./i18n/locale-format.ts";
import { formatLocalized } from "./i18n/datetime.ts";

export function html(lang: Language, preferred?: Language, ssoLogin = "", ssoError = "", turnstileSiteKey = "") {
  const t = (key: string) => translate(lang, key);
  // Fetch article text through the authenticated endpoint only.
  const uiCatalogs = JSON.stringify(catalogs, (key, value) =>
    key.startsWith("doc.") ? undefined : value,
  ).replaceAll("<", "\\u003c");
  return String.raw`<!doctype html>
<html lang="${lang}" dir="ltr">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${t("title")}</title>
    <style>
      :root {
        --bg: #f7f6f2;
        --card: #fffefa;
        --accent: #ad4828;
        --ink: #292620;
        --muted: #716c62;
        --line: #dedad0;
        --on: #fffefa;
        color-scheme: light;
      }
      :root.dark {
        --bg: #1f1e1d;
        --card: #282725;
        --accent: #f29a75;
        --ink: #f7f6f2;
        --muted: #c5bdb6;
        --line: #464340;
        --on: #1f1e1d;
        color-scheme: dark;
      }
      * {
        box-sizing: border-box;
      }
      body {
        margin: 0;
        background: var(--bg);
        color: var(--ink);
        font: 15px/1.55 system-ui;
        overflow-wrap: anywhere;
      }
      #language { width: auto; }
      header {
        background: var(--card);
        border-bottom: 1px solid var(--line);
      }
      .wrap,
      main {
        max-width: 1120px;
        margin: auto;
        padding: 0 24px;
      }
      .row,
      nav {
        display: flex;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
      }
      header .wrap {
        min-height: 78px;
        justify-content: space-between;
        padding-block: 14px;
      }
      .brand {
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: 21px;
        font-weight: 740;
        letter-spacing: -0.9px;
      }
      svg {
        background: var(--accent);
        border-radius: 11px;
        color: var(--on);
      }
      button,
      input,
      textarea,
      select,
      .button {
        border: 1px solid var(--line);
        background: var(--card);
        color: inherit;
        border-radius: 9px;
        padding: 11px 14px;
        font: inherit;
      }
      input:not([type="checkbox"]),
      select,
      textarea {
        display: block;
        width: 100%;
        margin-top: 6px;
      }
      button,
      .button,
      summary {
        cursor: pointer;
        font-weight: 600;
        text-decoration: none;
      }
      button:hover,
      .button:hover,
      summary,
      a {
        color: var(--accent);
        border-color: var(--accent);
      }
      .primary,
      nav .active,
      .primary:hover {
        background: var(--accent);
        color: var(--on);
        border-color: var(--accent);
      }
      nav button {
        border-color: transparent;
        font-size: 14px;
      }
      main {
        padding-block: 40px;
      }
      h1,
      h2,
      h3,
      p {
        margin: 0 0 14px;
      }
      h1 {
        font: normal clamp(34px, 5vw, 52px)/1.1 Georgia;
        letter-spacing: -1.6px;
      }
      h2 {
        font-size: 21px;
        letter-spacing: -0.6px;
      }
      small,
      .label,
      .tag {
        color: var(--accent);
        font-size: 12px;
        letter-spacing: 0.08em;
        font-weight: 700;
        text-transform: uppercase;
      }
      p {
        color: var(--muted);
      }
      article,
      aside {
        background: var(--card);
        border: 1px solid var(--line);
        padding: 26px;
        border-radius: 18px;
        margin: 18px 0;
      }
      .grid {
        display: grid;
        grid-template-columns: minmax(0, 1.75fr) minmax(0, 1fr);
        gap: 22px;
      }
      .fields {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 185px), 1fr));
        gap: 14px;
      }
      label {
        display: block;
        font-size: 14px;
        font-weight: 550;
        margin-bottom: 14px;
      }
      input,
      select,
      textarea {
        font-weight: 400;
        accent-color: var(--accent);
      }
      textarea {
        resize: vertical;
      }
      .choice,
      .tag {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        border: 1px solid var(--line);
        border-radius: 30px;
        padding: 7px 12px;
        margin: 4px 5px 5px 0;
        background: var(--bg);
      }
      .choice:has(:checked) {
        color: var(--accent);
        border-color: var(--accent);
      }
      fieldset {
        padding: 0;
        border: 0;
        margin: 18px 0;
        min-width: 0;
      }
      legend {
        font-weight: 650;
        margin-bottom: 6px;
      }
      hr {
        border: 0;
        border-top: 1px solid var(--line);
        margin: 22px 0;
      }
      .login {
        max-width: 490px;
        margin: 5vh auto;
      }
      .login-alert {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        margin: 0 0 18px;
        padding: 16px 18px;
        border: 3px solid #7f1d1d;
        border-radius: 12px;
        background: #b91c1c;
        color: #fff;
        font-size: 18px;
        font-weight: 750;
        line-height: 1.35;
        scroll-margin: 16px;
      }
      .login-alert[hidden] {
        display: none !important;
      }
      .login-alert svg {
        flex: none;
        width: 28px;
        height: 28px;
        background: transparent;
        border-radius: 0;
        color: #fff;
      }
      .login-alert strong {
        display: block;
        font-size: 18px;
        font-weight: 750;
        color: #fff;
      }
      :root.dark .login-alert {
        background: #dc2626;
        border-color: #fecaca;
        color: #fff;
      }
      progress {
        width: 100%;
        height: 10px;
        accent-color: var(--accent);
      }
      .score {
        margin-left: auto;
        font: 36px Georgia;
        color: var(--accent);
      }
      #message {
        position: fixed;
        bottom: 20px;
        left: 50%;
        transform: translateX(-50%);
        background: var(--ink);
        color: var(--bg);
        padding: 12px 22px;
        border-radius: 12px;
        z-index: 1;
      }
      #message:empty,
      [hidden] {
        display: none !important;
      }
      details {
        margin: 14px 0;
      }
      .cf-turnstile {
        margin: 12px 0;
      }
      summary {
        padding: 8px 0;
      }
      section {
        scroll-margin-top: 30px;
      }
      footer {
        text-align: center;
        padding: 20px;
        color: var(--muted);
      }
      #helpPanel { max-width: 790px; margin: auto; }
      #helpPanel summary { font-size: 19px; }
      #helpPanel summary p { font-size: 15px; font-weight: 400; margin-bottom: 0; }
      .helpText { white-space: pre-wrap; margin-top: 12px; }
      #chat { max-height: 46vh; overflow-y: auto; }
      #chat article { padding: 16px 20px; }
      #chat article:nth-child(odd) { margin-left: 10%; }
      .sources { gap: 6px; }
      .sources button { margin-top: 10px; border-radius: 20px; font-size: 13px; padding: 6px 12px; }
      @media (max-width: 850px) {
        .grid {
          display: block;
        }
        nav {
          order: 3;
          gap: 2px;
          width: 100%;
        }
        nav button {
          padding: 9px;
          font-size: 13px;
          flex: auto;
        }
        main,
        .wrap {
          padding-inline: 14px;
        }
        article,
        aside {
          padding: 18px;
        }
      }
    </style>
  </head>
  <body>
    <header>
      <div class="wrap row">
        <div class="brand">
          <svg width="36" height="36" viewBox="0 0 36 36" aria-hidden="true">
            <path
              stroke="currentColor"
              stroke-width="2.5"
              stroke-linejoin="round"
              fill="none"
              d="M4 19H11L15 8L20 28L24 16L26 19H32"
            /></svg
          >Blasto Pulse
        </div>
        <nav></nav>
        <div class="row">
          <select id="language" aria-label="${t("language")}">
            <option value="en" lang="en">${t("english")}</option>
            <option value="es" lang="es" ${lang === "es" ? "selected" : ""}>${t("spanish")}</option>
          </select>
          <button id="theme" aria-label="${t("theme")}">◐</button>
        </div>
      </div>
    </header>
    <main></main>
    <div id="message" role="status"></div>
    <footer>${t("footer")}</footer>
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
      function syncLanguage() {
        document.documentElement.lang = lang;
        document.documentElement.dir = "ltr";
        document.title = t("title");
        $("footer").textContent = t("footer");
        $("#theme").ariaLabel = t("theme");
        $("#language").ariaLabel = t("language");
        $("#language").value = lang;
        $("#message").textContent = "";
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
        if (user && currentTab === 1) cards();
        if (user && currentTab === 4) $('#helpPanel input')?.oninput?.();
      };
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
        return target ? page(4, target) : page(0);
      }
      const human = (v) => esc(t(v));
      const btn = (label, action, key = "", primary = false) =>
        '<button type="button" data-action="' +
        action +
        '" data-key="' +
        esc(key) +
        '" class="' +
        (primary ? "primary" : "") +
        '">' +
        esc(label) +
        "</button>";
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
      const submit = (t) => '<button class="primary">' + t + "</button>";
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
        timer,
        reset = location.hash.match(/^#reset=(.+)$/)?.[1];
      if (reset) history.replaceState(null, "", "/");
      function notice(t) {
        $("#message").textContent = t;
        clearTimeout(timer);
        timer = setTimeout(() => ($("#message").textContent = ""), 4500);
      }
      function theme(on) {
        document.documentElement.classList.toggle("dark", on);
        localStorage.theme = on ? "dark" : "light";
      }
      theme(
        localStorage.theme
          ? localStorage.theme === "dark"
          : matchMedia("(prefers-color-scheme:dark)").matches,
      );
      $("#theme").onclick = () => theme(localStorage.theme !== "dark");
      async function api(path, data, method = data ? "POST" : "GET", download = false) {
        const response = await fetch("/api/" + path, {
          method,
          headers: {
            "Accept-Language": lang,
            "Content-Type": "application/json",
            ...(user && (path === "help/ask" || path === "settings" || path.startsWith("trust/"))
              ? { "X-Pulse-User": user.id } : {}),
          },
          body: data ? JSON.stringify(data) : undefined,
        });
        if (download && response.ok) return response.blob();
        const result = await response.json();
        if (!response.ok) {
          if (response.status === 402 && result.code === "LICENSE_SUSPENDED") location.reload();
          if (response.status === 401 && !result.code && !path.startsWith("auth/")) auth("login");
          throw Object.assign(new Error(result.error), result);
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
        const text = typeof error?.error === "string" ? error.error.trim() : "";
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
        leaveHealth();
        trustFlags = null;
        user = null;
        loadChat();
        if (ssoLogin) mode = "login";
        if (authMode && authMode !== mode) {
          loginError = "";
          loginErrorKey = "";
        }
        authMode = mode;
        const creating = mode === "setup" || mode === "register";
        $("nav").innerHTML = "";
        const names = {
          setup: t("ownerSetup"),
          login: t("login"),
          register: t("register"),
          "forgot-password": t("requestReset"),
          "reset-password": t("reset"),
        };
        main.innerHTML =
          '<article class="login"><small>Blasto Pulse</small><h1>' +
          names[mode] +
          "</h1><p>" +
          t("intro") +
          "</p>" +
          loginAlertMarkup() +
          (ssoLogin
            ? '<a class="button primary" href="' + ssoLogin + '">' + t("ssoLogin") + "</a></article>"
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
          '<hr><div class="row">' +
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
          if (user && target) return page(4, target).catch(report);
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
            '<article><small>' + esc(doc.category) + '</small><details id="doc-' +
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
          chat.map(m => '<article><small>' +
            (m.role === "user" ? t("helpYou") : t("helpAssistant")) +
            '</small><div class="helpText">' + esc(m.content) +
            '</div><div class="row sources">' +
            (m.citations || []).map(c => btn(c.title, "citation", c.id)).join("") +
            '</div></article>').join("") +
          (sending ? "<p>" + t("loading") + "</p>" : "") +
          '</div><form id="ask"><label>' + t("helpQuestion") +
          '<textarea rows="3" name="question" maxlength="4000" required' +
          (sending ? " disabled" : "") + '></textarea></label><div class="row">' +
          (sending ? "" : submit(t("helpSend")) + btn(t("helpClear"), "clearChat")) +
          '</div></form>';
        $("#chat").scrollTop = $("#chat").scrollHeight;
      }
      async function ask(question) {
        if (sending) return;
        const content = question.trim();
        if (!content || content.length > 4000) return notice(t("invalidHelp"));
        const thread = chat;
        thread.push({ role: "user", content });
        sending = true;
        renderChat();
        let failed = false;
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
          failed = true;
          report(e);
        }
        sending = false;
        storeChat();
        if (currentTab === 4 && currentKey === "assistant") {
          renderChat();
          const input = $("#ask textarea");
          if (failed) input.value = content;
          input.focus();
        }
      }
      function renderNav() {
        $("nav").innerHTML = tabs()
          .map((t, i) => btn(t, "tab", i, currentTab === i))
          .join("");
      }
      async function page(tab, key, article) {
        const previousHealth = health;
        leaveHealth();
        main.oninput = null;
        sharedProject = null;
        currentTab = tab;
        currentKey = key;
        renderNav();
        main.innerHTML = "<p>" + t("loading") + "</p>";
        scrollTo(0, 0);
        if (tab === 4) return helpView(key, article);
        if (tab === 5) return healthView(previousHealth);
        if (tab === 0) {
          const { runs } = await api("research/runs");
          if (currentTab !== tab) return;
          main.innerHTML =
            "<small>" +
            t("discovery") +
            "</small><h1>" +
            t("friction") +
            "</h1><p>" +
            t("start") +
            '</p><div class="grid"><article>' +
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
            "</form>" : "<p>" + t("readOnly") + "</p>") +
            "</article><div><aside><small>" +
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
            "</aside><aside><h2>" +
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
          main.innerHTML =
            "<small>" +
            t("ranked") +
            "</small><h1>" +
            t("opportunities") +
            '</h1><div class="fields">' +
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
            '</select></label></div><div id="cards"></div>';
          main.oninput = cards;
          cards();
          return;
        }
        if (tab === 2) {
          sheets = (await api("worksheets")).worksheets;
          if (currentTab !== tab) return;
          const w = sheets.find((x) => x.id === key) ?? sheets[0];
          main.innerHTML =
            "<small>" +
            t("planning") +
            "</small><h1>" +
            t("worksheets") +
            "</h1>" +
            (w
              ? '<div class="grid"><article><label>' +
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
                "</form></article><aside><h2>" +
                t("complete", { percent: w.completion_pct }) +
                '</h2><progress max="100" value="' +
                w.completion_pct +
                '"></progress><p>' +
                t("confirm") +
                "</p>" +
                w.sections
                  .map(
                    (s) =>
                      '<p><a href="#sec-' + s.id + '">' + human(s.label) + "</a></p>",
                  )
                  .join("") +
                '<a class="button" href="/api/worksheets/' +
                w.id +
                '/export">' +
                t("export") +
                "</a></aside></div>"
              : "<article>" +
                t("open") +
                " " +
                btn(t("opportunities"), "tab", 1) +
                "</article>");
          if (w) $("#sheet").onchange = (e) => page(2, e.target.value).catch(report);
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
          (trustFlags ? btn(t("trust.health"), "tab", 5) : "") +
          '<div class="grid"><div><article><h2>' +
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
          "<p>" +
          t("memory") +
          "</p>" +
          (canEdit() ? submit(t("save")) : "<p>" + t("readOnly") + "</p>") +
          "</form></article><article><h2>" +
          t("sharing") +
          "</h2>" +
          opps
            .map((o) =>
              o.workspace_id === user.workspace_id
                ? "<p>" + (canEdit() ? btn(o.title, "shares", o.id) : esc(o.title)) + "</p>"
                : "<p>" + t("shared") + " · " + esc(o.title) + "</p>",
            )
            .join("") +
          '<div id="sharing"></div></article></div><aside><h2>' +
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
        return "<article><small>" + human("recovery." + status.recovery_status) +
          "</small><h2>" + t("recoveryTitle") + '</h2><div class="row"><b>' +
          t("schemaVersion", { version: status.schema_version }) + "</b><span>" +
          t("migrations") + " · " + human("migration." + status.migration_status) +
          "</span><span>" + t("watchdog", { crashes: watch.crashes, threshold: watch.threshold }) +
          "</span></div>" +
          (options.length
            ? "<p><label>" + t("snapshots", { count: options.length }) +
              '<select id="snapshot">' + options.join("") + "</select></label></p>"
            : "<p>" + t("noSnapshots") + "</p>") +
          '<div class="row">' +
          (status.safe_mode ? "" : btn(t("createSnapshot"), "snapshot", "", true)) +
          btn(t("runMigrations"), "migrate") +
          (options.length ? btn(t("rollback"), "rollback") : "") +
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
                '<article><div class="row"><h2>' +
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
                "</details>" +
                (o.stress_test
                  ? "<aside><h2>" +
                    t("stress") +
                    "</h2>" +
                    Object.entries(o.stress_test)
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
                    "</aside>"
                  : "") +
                (canEdit()
                  ? '<div class="row">' +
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
          "<article>" +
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
      function report(e) {
        if (!user && authMode) return showLoginError(e);
        notice((e.ok === false && e.message) || e.error || t("failed"));
      }
      async function click({ action, key: k }) {
        if (action.startsWith("trust.")) return trustClick(action.slice(6), k);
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
            return;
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
            return;
          }
        }
        if (form.id === "run") {
          notice(t("running"));
          const { run } = await api("research/runs", {
            industry: b.industry,
            persona: b.persona,
            workflow: b.workflow,
            model: b.model,
            lenses: data.getAll("lenses"),
            ...answers(data, cap.prompts),
          });
          notice(run.source === "offline" ? t("offlineReady") : t("coreReady"));
          return page(1, run.id);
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
            },
            "PATCH",
          );
          await discoverTrust();
          notice(t("saved"));
          return page(3);
        }
        if (form.id === "plan") {
          await api(
            "worksheets/" + k,
            answers(data, sheets.find((w) => w.id === k).sections),
            "PATCH",
          );
          return page(2, k);
        }
        if (form.id === "share") {
          await api("projects/" + k + "/shares", b);
          return sharing(k);
        }
      }
      document.onclick = (e) => {
        const button = e.target.closest("[data-action]");
        if (button) {
          button.disabled = true;
          click(button.dataset)
            .catch(report)
            .finally(() => (button.disabled = false));
        }
      };
      document.onsubmit = (e) => {
        e.preventDefault();
        const button = e.target.querySelector("button");
        button.disabled = true;
        save(e.target)
          .catch(report)
          .finally(() => (button.disabled = false));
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

export function billing(lang: Language, renewUrl: string, nonce: string, preferred?: Language) {
  const labels = (language: Language) => ["title", "billing.lock", "billing.renew"]
    .map(key => translate(language, key));
  const copy = JSON.stringify({ en: labels("en"), es: labels("es") }).replaceAll("<", "\\u003c");
  return `<!doctype html><html lang="${lang}" dir="ltr"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${translate(lang, "title")}</title>
<style>
html{color-scheme:light dark}body{font:1.2rem/1.6 system-ui;max-width:32rem;margin:18vh auto;padding:2rem}a{display:inline-block;background:#a43f24;color:white;padding:.6rem 1rem;border-radius:.5rem}</style>
<main><h1>Blasto Pulse</h1><p>${translate(lang, "billing.lock")}</p>
<a href="${renewUrl}">${translate(lang, "billing.renew")}</a></main>
<script nonce="${nonce}">
  const root = document.documentElement;
  const normalize = ${normalizeLanguage};
  const language = ${JSON.stringify(preferred ?? null)} || normalize(localStorage.locale) || root.lang;
  const labels = ${copy}[language];
  root.lang = language;
  if (["light", "dark"].includes(localStorage.theme)) root.style.colorScheme = localStorage.theme;
  document.title = labels[0];
  document.querySelector("p").textContent = labels[1];
  document.querySelector("a").textContent = labels[2];
</script></html>`;
}

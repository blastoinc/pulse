export const switcherStyle = String.raw`
#switcher { flex:0 1 auto; position:relative; min-width:0; max-width:240px; color:var(--blasto-ink); font:500 14px/20px var(--blasto-font-body) }
#switcher img { width:20px; height:20px; flex:none; border-radius:21.875% }
:root[data-theme="dark"] #switcher img { box-shadow:0 0 0 1px var(--blasto-line-strong) }
#switcher svg { color:var(--blasto-muted); flex:none }
#switcher .app-pill, #switcher .app {
  display:flex; align-items:center; gap:8px; color:inherit; background:transparent; font:inherit; cursor:pointer;
  max-width:100%; min-height:32px; height:32px; padding:0 10px 0 6px; border:1px solid transparent;
  border-radius:var(--blasto-radius-pill); font-weight:600; white-space:nowrap; transition:background-color var(--blasto-dur-fast) var(--blasto-ease);
}
#switcher .app-pill { background:var(--blasto-module-soft); border-color:var(--blasto-module-border); color:var(--blasto-module-accent-text) }
#switcher .app-pill span { overflow:hidden; text-overflow:ellipsis }
#switcher .app-pill .chevron { flex:none; font-size:12px; line-height:1 }
#switcher .app:hover { background:var(--blasto-surface-hover) }
#switcher .app:active { background:var(--blasto-bg-sunken) }
#switcher button.app-pill:hover, #switcher [aria-expanded=true].app-pill { border-color:var(--blasto-module-accent) }
#switcher button:focus-visible, #switcher dialog { outline:2px solid var(--blasto-focus); outline-offset:2px }
#switcher [aria-current=page].app,#switcher [aria-selected=true].app { background:var(--blasto-module-soft); font-weight:600 }
#switcher [aria-expanded=true].app-pill .chevron { transform:rotate(180deg); display:inline-block }
#switcher .panel {
  background:var(--blasto-surface-raised); color:var(--blasto-ink); border:1px solid var(--blasto-line); box-shadow:var(--blasto-shadow-overlay);
  width:240px; max-width:calc(100vw - 32px); border-radius:var(--blasto-radius-card); padding:6px;
  max-height:calc(100vh - 72px); overflow:auto;
}
#switcher .popup { position:absolute; left:0; top:calc(100% + 6px); z-index:1000 }
.popup .label { color:var(--blasto-muted); padding:6px 10px 4px; font-size:11px; font-weight:600; text-transform:uppercase; letter-spacing:var(--blasto-tracking-eyebrow) }
#switcher .app { width:100%; height:40px; gap:10px; padding:0 10px; border-radius:var(--blasto-radius-input); font-weight:500 }
#switcher .app + .app { margin-top:2px }
#switcher .app:focus-visible,#switcher [aria-selected=true].app { outline:2px solid var(--blasto-focus); outline-offset:-2px }
#switcher .app b { margin-left:auto; font-size:16px; color:var(--blasto-module-accent-text) }
#switcher kbd { flex:none; white-space:nowrap; font:11px var(--blasto-font-mono); border:1px solid var(--blasto-line-strong); border-radius:4px; padding:1px 5px; color:var(--blasto-muted) }
.popup .hint { display:flex; justify-content:space-between; margin-top:6px; border-top:1px solid var(--blasto-line); padding:8px 10px; font-size:12px; color:var(--blasto-muted) }
#switcher dialog.panel { width:480px; margin:max(48px,12vh) auto 0; max-height:80vh; border-radius:var(--blasto-radius-lg); padding:0 }
#switcher dialog::backdrop { background:rgba(20,19,24,.55) }
#switcher .search { display:flex; align-items:center; gap:10px; height:48px; padding:0 16px; border-bottom:1px solid var(--blasto-line) }
#switcher input { margin:0; padding:0; min-width:0; min-height:0; background:none; border:none; outline:none; font-size:15px }
#switcher input::placeholder { color:var(--blasto-muted) }
#switcher [role=listbox] { padding:6px }
#switcher dialog .app { height:44px; gap:12px; padding:0 12px }
#switcher .empty { text-align:center; padding:16px; color:var(--blasto-muted) }
#switcher-status, #switcher .live { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%) }
@media(prefers-color-scheme:dark) {
  :root:not([data-theme="light"]) #switcher img { box-shadow:0 0 0 1px var(--blasto-line-strong) }
}
@media(max-width:767px) {
  #switcher { max-width:62% }
  #switcher .app-pill { min-height:36px; height:36px }
  #switcher button.app-pill { min-height:44px; height:44px }
  #switcher .app, #switcher dialog .app { height:48px }
  #switcher input { font-size:16px }
  .popup .hint { display:none }
}
@media(prefers-reduced-motion:reduce) {
  #switcher .app-pill, #switcher .app, #switcher .app-pill .chevron { transition:none }
}
`;

export const switcherUI = String.raw`
const switcher = (() => {
  const root = $("#switcher") || { innerHTML: "" }, mark = root.innerHTML;
  const catalog = [
    ["command-center", "Command Center", "command"],
    ["core", "Blasto Core", "core"],
    ["vibe", "Blasto Vibe", "vibe"],
    ["pulse", "Blasto Pulse", "pulse"],
    ["bots", "Blasto Bots", "bots"],
    ["admin", "Blasto Admin", "admin"],
  ];
  let accountId, state, generation = 0, last = 0, cleanup;
  const icon = key => '<img src="/repo-icons/' + esc(key) + '.svg" width="20" height="20" alt="">';
  function siblingApps() {
    const host = globalThis.location?.hostname || "";
    const env = host === "dev.blasto.dev" || host.endsWith(".dev.blasto.dev") ? ".dev.blasto.dev"
      : host === "blasto.dev" || host.endsWith(".blasto.dev") ? ".blasto.dev" : "";
    if (!env) return [];
    return catalog.map(([id, name, subdomain]) => ({
      id, name, icon_key: id, web_url: "https://" + subdomain + env,
    }));
  }
  function appsFor(payload) {
    const listed = payload?.entitled_apps ?? [];
    const byId = Object.fromEntries(listed.map(app => [app.id, app]));
    const fallback = siblingApps();
    const merged = catalog.map(([id, name]) => {
      const app = byId[id] || fallback.find(item => item.id === id);
      return app ? { ...app, name } : null;
    }).filter(Boolean);
    return merged.length ? merged : listed;
  }
  function currentState() {
    const apps = appsFor(state);
    return { current_app: "pulse", revision: state?.revision ?? 0, entitled_apps: apps };
  }
  // The same apps, as links in the mobile menu.
  function renderSheet() {
    const sheet = $("#sheetApps"), apps = currentState().entitled_apps;
    if (!sheet) return;
    sheet.innerHTML = !apps.length ? "" :
      '<span class="eyebrow">' + esc(t("switcher_sheet_title")) + '</span>' + apps.map(app => {
        const label = icon(app.icon_key) + '<span>' + esc(app.name) + '</span>';
        return app.id === "pulse"
          ? '<button type="button" class="nav-item" aria-current="page">' + label + '</button>'
          : '<a class="nav-item" rel="noopener noreferrer" href="' + esc(app.web_url) + '">' + label + '</a>';
      }).join("");
  }
  function render() {
    cleanup?.();
    cleanup = null;
    const view = currentState();
    const apps = view.entitled_apps;
    renderSheet();
    if (!root) return;
    if (!apps.length) {
      root.innerHTML = mark;
      return;
    }
    if (typeof root.querySelector !== "function") {
      root.innerHTML = mark;
      return;
    }
    const label = esc(t("switcher_menu_label"));
    const shortcut = /Mac|iPhone|iPad/.test(device?.platform) ? "⌘K" : "Ctrl+K";
    root.innerHTML =
      '<button type="button" class="app-pill" aria-haspopup="menu" aria-expanded="false" aria-controls="blasto-app-switcher-menu" aria-label="' + esc(t("switcher_aria_label")) + '">' +
      icon("pulse") + '<span>Blasto Pulse</span><span class="chevron" aria-hidden="true">▾</span></button>' +
      '<div class="popup panel" hidden><div class="label">' + label + '</div>' +
      '<div id="blasto-app-switcher-menu" role="menu" aria-label="' + label + '"></div>' +
      (apps.length > 1 ? '<div class="hint">' + esc(t("switcher_shortcut_hint")) + '<kbd>' + shortcut + '</kbd></div>' : '') +
      '</div>' +
      (apps.length > 1
        ? '<dialog class="panel" role="dialog" aria-modal="true" aria-label="' + label + '">' +
          '<div class="search"><svg width="16" height="16" aria-hidden="true" stroke="currentColor" fill="none"><circle cx="6" cy="6" r="5"/><path d="M10 10l5 5"/></svg>' +
          '<input role="combobox" aria-expanded="true" aria-controls="app-results" aria-autocomplete="list" aria-label="' + esc(t("switcher_search_placeholder")) +
          '" placeholder="' + esc(t("switcher_search_placeholder")) + '"><kbd>' + "Esc" + '</kbd></div>' +
          '<div id="app-results" role="listbox" aria-label="' + label + '"></div><div aria-live="polite"></div></dialog>'
        : '');
    const trigger = root.querySelector(".app-pill"), popup = root.querySelector(".popup");
    const menu = popup.querySelector("[role=menu]"), dialog = root.querySelector("dialog");
    const input = dialog?.querySelector("input"), list = dialog?.querySelector("[role=listbox]");
    const status = dialog?.querySelector("[aria-live]");
    let previous, matches, selected;
    function close(restore = true) {
      popup.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      const target = dialog?.open ? previous : trigger;
      if (dialog?.open) dialog.close();
      if (restore) target?.focus();
    }
    function activate(app, event) {
      if (!app) return;
      close();
      if (app.id === "pulse") return;
      if (event.ctrlKey || event.metaKey || event.button === 1)
        window.open(app.web_url, "_blank", "noopener,noreferrer");
      else location.assign(app.web_url);
    }
    function rows(container, items) {
      container.innerHTML = items.map(app => {
        const current = app.id === "pulse";
        return '<button type="button" class="app" tabindex="-1" role="' +
          (container === menu ? "menuitem" : "option") + '" id="' + container.id + '-' + esc(app.id) + '"' +
          (current ? ' aria-current="page"' : '') + '>' + icon(app.icon_key) + esc(app.name) +
          (current ? '<b aria-label="' + esc(t("switcher_current_badge")) + '">✓</b>' : '') + '</button>';
      }).join("");
      Array.from(container.children).forEach((row, i) => {
        row.onclick = event => activate(items[i], event);
        row.onauxclick = event => { if (event.button === 1) activate(items[i], event); };
        if (container === list) row.onmousedown = event => event.preventDefault();
      });
    }
    rows(menu, apps);
    function showMenu(index) {
      popup.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      menu.children[index].focus();
    }
    trigger.onclick = () => popup.hidden ? showMenu(0) : close();
    function select(index) {
      input.removeAttribute("aria-activedescendant");
      if (!matches.length) return;
      selected = (index + matches.length) % matches.length;
      Array.from(list.children).forEach((row, i) => row.setAttribute("aria-selected", String(i === selected)));
      const row = list.children[selected];
      input.setAttribute("aria-activedescendant", row.id);
      row.scrollIntoView({ block: "nearest" });
    }
    if (input) input.oninput = () => {
      matches = apps.filter(app => app.name.toLowerCase().includes(input.value.trim().toLowerCase()));
      rows(list, matches);
      status.className = matches.length ? "live" : "empty";
      status.textContent = matches.length ? t("switcher_menu_label") + ": " + matches.length : t("switcher_no_results");
      select(0);
    };
    function keydown(event) {
      const key = event.key;
      if ((event.metaKey || event.ctrlKey) && key.toLowerCase() === "k") {
        if (apps.length < 2 || !dialog) return;
        event.preventDefault();
        if (!dialog.open) {
          BlastoUI.closeNavSheet();
          previous = popup.hidden ? document.activeElement : trigger;
          close(false);
          input.value = "";
          dialog.showModal();
          input.oninput();
        }
        input.focus();
        return;
      }
      const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
      if (dialog?.open) {
        if (key === "Escape") close();
        else if (key === "Tab") input.focus();
        else if (step) select(selected + step);
        else if (key === "Enter") activate(matches[selected], event);
        else return;
      } else if (popup.hidden) {
        if (!step || event.target !== trigger) return;
        showMenu(step > 0 ? 0 : apps.length - 1);
      } else {
        const index = Array.from(menu.children).indexOf(document.activeElement);
        if (key === "Escape") close();
        else if (key === "Tab") return close(false);
        else if (step) showMenu((index + step + apps.length) % apps.length);
        else if (key === "Home" || key === "End") showMenu(key === "Home" ? 0 : apps.length - 1);
        else if (key === "Enter" || key === " ") activate(apps[index], event);
        else return;
      }
      event.preventDefault();
    }
    function outside(event) {
      if (!popup.hidden && !root.contains(event.target)) close();
      if (dialog?.open && event.target === dialog) close();
    }
    document.addEventListener("keydown", keydown);
    document.addEventListener("click", outside);
    cleanup = () => {
      close(false);
      document.removeEventListener("keydown", keydown);
      document.removeEventListener("click", outside);
    };
  }
  async function refresh(force = false) {
    if (!accountId || (!force && Date.now() - last < 60000)) return;
    const request = ++generation;
    last = Date.now();
    try {
      const response = await fetch("/api/app-switcher", { headers: { "X-Pulse-User": accountId } });
      if (request !== generation) return;
      if (response.status === 402) {
        reset();
        location.reload();
        return;
      }
      if (!response.ok) {
        if (response.status >= 500) throw Error();
        return reset();
      }
      const data = await response.json();
      if (request !== generation) return;
      $("#switcher-status").textContent = "";
      if (state?.revision === data.switcher.revision) return;
      state = data.switcher;
      render();
    } catch {
      if (request !== generation) return;
      last = 0;
      render();
      $("#switcher-status").textContent = t("switcher_error");
    }
  }
  function reset(next) {
    generation++;
    accountId = next?.id;
    if (!next) state = typeof initialSwitcher === "undefined" ? state : initialSwitcher;
    render();
    $("#switcher-status").textContent = "";
    if (accountId) refresh(true);
  }
  if (typeof initialSwitcher !== "undefined" && initialSwitcher) state = initialSwitcher;
  render();
  globalThis.addEventListener?.("focus", () => refresh());
  document.addEventListener?.("visibilitychange", () => { if (!document.hidden) refresh(); });
  globalThis.addEventListener?.("entitlements-changed", () => refresh(true));
  return { reset, render };
})();
`;

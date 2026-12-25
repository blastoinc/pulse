export const switcherStyle = String.raw`
#switcher { flex:none; position:relative; min-width:44px; color:var(--blasto-ink); font:500 14px/20px var(--blasto-font-body) }
#switcher img { width:20px; height:20px; flex:none; border-radius:21.875% }
:root[data-theme="dark"] #switcher img { box-shadow:0 0 0 1px var(--blasto-line-strong) }
#switcher svg.grid { width:18px; height:18px; color:var(--blasto-ink); flex:none }
#switcher .app-grid, #switcher .app {
  display:flex; align-items:center; gap:8px; color:inherit; background:transparent; font:inherit; cursor:pointer;
  max-width:100%; min-width:44px; min-height:44px; height:44px; padding:0; border:1px solid transparent;
  border-radius:var(--blasto-radius-md); font-weight:600; white-space:nowrap; transition:background-color var(--blasto-dur-fast) var(--blasto-ease);
}
#switcher .app-grid { justify-content:center; background:var(--blasto-module-soft); border-color:var(--blasto-module-border); color:var(--blasto-module-accent-text) }
#switcher .app:hover { background:var(--blasto-surface-hover) }
#switcher .app:active { background:var(--blasto-bg-sunken) }
#switcher button.app-grid:hover, #switcher [aria-expanded=true].app-grid { border-color:var(--blasto-module-accent) }
#switcher button:focus-visible, #switcher dialog { outline:2px solid var(--blasto-focus); outline-offset:2px }
#switcher [aria-current=page].app,#switcher [aria-selected=true].app { background:var(--blasto-module-soft); font-weight:600 }
#switcher .panel {
  background:var(--blasto-surface-raised); color:var(--blasto-ink); border:1px solid var(--blasto-line); box-shadow:var(--blasto-shadow-overlay);
  width:min(280px, calc(100vw - 24px)); max-width:calc(100vw - 24px); border-radius:var(--blasto-radius-card); padding:6px;
  max-height:calc(100vh - 72px); overflow:auto;
}
#switcher .popup { position:absolute; left:0; top:calc(100% + 6px); z-index:1000 }
.popup .label { color:var(--blasto-muted); padding:6px 10px 4px; font-size:11px; font-weight:600; text-transform:uppercase; letter-spacing:var(--blasto-tracking-eyebrow) }
#switcher .app { width:100%; min-height:48px; height:auto; gap:10px; padding:8px 10px; border-radius:var(--blasto-radius-input); font-weight:500; white-space:normal }
#switcher .app + .app { margin-top:2px }
#switcher .app:focus-visible,#switcher [aria-selected=true].app { outline:2px solid var(--blasto-focus); outline-offset:-2px }
#switcher .app .copy { display:flex; flex-direction:column; min-width:0; gap:1px }
#switcher .app .copy span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
#switcher .app .copy small { color:var(--blasto-muted); font-size:12px; font-weight:400; line-height:16px }
#switcher .app b { margin-left:auto; font-size:16px; color:var(--blasto-module-accent-text) }
#switcher kbd { flex:none; white-space:nowrap; font:11px var(--blasto-font-mono); border:1px solid var(--blasto-line-strong); border-radius:4px; padding:1px 5px; color:var(--blasto-muted) }
.popup .hint { display:flex; justify-content:space-between; margin-top:6px; border-top:1px solid var(--blasto-line); padding:8px 10px; font-size:12px; color:var(--blasto-muted) }
#switcher dialog.panel { width:480px; margin:max(48px,12vh) auto 0; max-height:80vh; border-radius:var(--blasto-radius-lg); padding:0 }
#switcher dialog::backdrop { background:rgba(20,19,24,.55) }
#switcher .search { display:flex; align-items:center; gap:10px; height:48px; padding:0 16px; border-bottom:1px solid var(--blasto-line) }
#switcher input { margin:0; padding:0; min-width:0; min-height:0; background:none; border:none; outline:none; font-size:15px }
#switcher input::placeholder { color:var(--blasto-muted) }
#switcher [role=listbox] { padding:6px }
#switcher dialog .app { min-height:48px; gap:12px; padding:8px 12px }
#switcher .empty { text-align:center; padding:16px; color:var(--blasto-muted) }
#switcher-status, #switcher .live { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%) }
#sheetApps .nav-item { min-height:48px; align-items:center }
#sheetApps .nav-item small { display:block; color:var(--blasto-muted); font-weight:400 }
@media(prefers-color-scheme:dark) {
  :root:not([data-theme="light"]) #switcher img { box-shadow:0 0 0 1px var(--blasto-line-strong) }
}
@media(max-width:767px) {
  #switcher .app, #switcher dialog .app { min-height:48px }
  #switcher input { font-size:16px }
  .popup .hint { display:none }
  #switcher dialog.panel { width:min(480px, calc(100vw - 16px)); max-width:calc(100vw - 16px); margin:max(16px, 8vh) auto 0 }
}
@media(max-width:430px) {
  #switcher .popup { position:fixed; left:max(8px, env(safe-area-inset-left, 0px)); right:auto; top:calc(var(--blasto-topbar-h) + env(safe-area-inset-top, 0px) + 6px); width:min(280px, calc(100vw - 16px)) }
}
@media(prefers-reduced-motion:reduce) {
  #switcher .app-grid, #switcher .app { transition:none }
}
`;

export const switcherUI = String.raw`
const switcher = (() => {
  const root = $("#switcher") || { innerHTML: "" }, mark = root.innerHTML;
  let accountId, state, generation = 0, last = 0, cleanup;
  const grid = '<svg class="grid" viewBox="0 0 18 18" aria-hidden="true"><circle cx="3" cy="3" r="1.6" fill="currentColor"/><circle cx="9" cy="3" r="1.6" fill="currentColor"/><circle cx="15" cy="3" r="1.6" fill="currentColor"/><circle cx="3" cy="9" r="1.6" fill="currentColor"/><circle cx="9" cy="9" r="1.6" fill="currentColor"/><circle cx="15" cy="9" r="1.6" fill="currentColor"/><circle cx="3" cy="15" r="1.6" fill="currentColor"/><circle cx="9" cy="15" r="1.6" fill="currentColor"/><circle cx="15" cy="15" r="1.6" fill="currentColor"/></svg>';
  const icon = key => '<img src="/repo-icons/' + esc(key) + '.svg" width="20" height="20" alt="">';
  const subdomains = { "command-center": "command", core: "core", vibe: "vibe", pulse: "pulse", bots: "bots", admin: "admin" };
  function switcherSuffix(host) {
    host = String(host || "").toLowerCase();
    if (host === "dev.blasto.dev" || host.endsWith(".dev.blasto.dev")) return ".dev.blasto.dev";
    if (host === "blasto.dev" || host.endsWith(".blasto.dev")) return ".blasto.dev";
    if (host.includes("blasto.dev")) return "";
    return ".blasto.dev";
  }
  function siblingUrl(id, host) {
    const suffix = switcherSuffix(host), subdomain = subdomains[id];
    return suffix && subdomain ? "https://" + subdomain + suffix : "";
  }
  function hostedUrl(app) {
    const host = globalThis.location?.hostname || "";
    const fallback = siblingUrl(app.id, host);
    const url = app.web_url || "";
    if (!url) return fallback;
    try {
      const parsed = new URL(url);
      const stored = siblingUrl(app.id, parsed.hostname);
      if (fallback && stored && parsed.origin === stored) return fallback;
    } catch {}
    return url;
  }
  function currentState() {
    const apps = (state?.entitled_apps ?? []).map(app => ({ ...app, web_url: hostedUrl(app) })).filter(app => app.web_url);
    return { current_app: "pulse", revision: state?.revision ?? 0, entitled_apps: apps };
  }
  function describe(app) {
    const descriptions = {
      "command-center": t("switcher_desc_command_center"),
      core: t("switcher_desc_core"),
      vibe: t("switcher_desc_vibe"),
      pulse: t("switcher_desc_pulse"),
      bots: t("switcher_desc_bots"),
      admin: t("switcher_desc_admin"),
    };
    return descriptions[app.id] || "";
  }
  function renderSheet() {
    const sheet = $("#sheetApps"), apps = currentState().entitled_apps;
    if (!sheet) return;
    sheet.innerHTML = !apps.length ? "" :
      '<span class="eyebrow">' + esc(t("switcher_sheet_title")) + '</span>' + apps.map(app => {
        const label = icon(app.icon_key) + '<span>' + esc(app.name) + '<small>' + esc(describe(app)) + '</small></span>';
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
    if (typeof root.querySelector !== "function") {
      root.innerHTML = mark;
      return;
    }
    const label = esc(t("switcher_menu_label"));
    const shortcut = /Mac|iPhone|iPad/.test((typeof device !== "undefined" && device?.platform) || "") ? "⌘K" : "Ctrl+K";
    root.innerHTML =
      '<button type="button" class="app-grid" aria-haspopup="menu" aria-expanded="false" aria-controls="blasto-app-switcher-menu" aria-label="' + esc(t("switcher_aria_label")) + '">' +
      grid + '</button>' +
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
    const trigger = root.querySelector(".app-grid"), popup = root.querySelector(".popup");
    if (!trigger || !popup || typeof popup.querySelector !== "function") return;
    const menu = popup.querySelector("[role=menu]"), dialog = root.querySelector("dialog");
    if (!menu) return;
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
      if (!container) return;
      container.innerHTML = items.map(app => {
        const current = app.id === "pulse";
        return '<button type="button" class="app" tabindex="-1" role="' +
          (container === menu ? "menuitem" : "option") + '" id="' + container.id + '-' + esc(app.id) + '"' +
          (current ? ' aria-current="page"' : '') + '>' + icon(app.icon_key) +
          '<span class="copy"><span>' + esc(app.name) + '</span><small>' + esc(describe(app)) + '</small></span>' +
          (current ? '<b aria-label="' + esc(t("switcher_current_badge")) + '">✓</b>' : '') + '</button>';
      }).join("");
      Array.from(container.children || []).forEach((row, i) => {
        row.onclick = event => activate(items[i], event);
        row.onauxclick = event => { if (event.button === 1) activate(items[i], event); };
        if (container === list) row.onmousedown = event => event.preventDefault();
      });
    }
    rows(menu, apps);
    function showMenu(index) {
      if (!apps.length || !menu.children?.[index]) return;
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
      matches = apps.filter(app => (app.name + " " + describe(app)).toLowerCase().includes(input.value.trim().toLowerCase()));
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
  return { reset, render, switcherSuffix, siblingUrl };
})();
`;

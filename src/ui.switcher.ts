export const switcherStyle = String.raw`
header {
  position:sticky; top:0; z-index:100; height:48px; padding:0 16px;
  display:flex; align-items:center; justify-content:space-between;
  --line:#d9d9cf; --ink:#1f1e1d; --muted:#5b5c53; --soft:#fff1e6;
  --hover:#f2f1ed; --pressed:#e9e8e4; --scrim:rgba(31,30,29,.4);
  --shadow:0 8px 24px rgba(31,30,29,.12),0 2px 6px rgba(31,30,29,.08);
}
.dark header {
  --line:#3a3936; --ink:#f7f6f2; --muted:#a9a79d; --soft:#2e2521;
  --hover:#343331; --pressed:#3d3c3a; --scrim:rgba(0,0,0,.56);
  --shadow:0 8px 24px rgba(0,0,0,.48),0 2px 6px rgba(0,0,0,.32);
}
header .row { flex-wrap:nowrap; gap:6px }
header #theme,header #language,header #logout { height:32px; padding:0 8px; margin:0; font-size:14px }
header #logout { white-space:nowrap }
nav.wrap:not(:empty) { padding-block:10px; justify-content:center }
#switcher { position:relative; min-width:0; max-width:240px; color:var(--ink); font:500 14px/20px Inter,system-ui,sans-serif }
#switcher img { width:20px; height:20px; flex:none; border-radius:21.875% }
.dark #switcher img { box-shadow:0 0 0 1px rgba(169, 167, 157, 0.70) }
#switcher svg { background:none; color:var(--muted); flex:none; border-radius:0 }
#switcher .pill, #switcher .app {
  display:flex; align-items:center; gap:8px; color:inherit; background:transparent;
  max-width:100%; height:32px; padding:0 10px 0 6px; border:1px solid transparent;
  border-radius:9999px; font-weight:600; white-space:nowrap; transition:background-color 120ms ease-out;
}
#switcher .pill span { overflow:hidden; text-overflow:ellipsis }
#switcher button:hover { background:var(--hover) }
#switcher button:active { background:var(--pressed) }
#switcher button:focus-visible, #switcher dialog { outline:2px solid var(--accent); outline-offset:2px }
#switcher [aria-expanded=true].pill,#switcher [aria-current=page].app,#switcher [aria-selected=true].app { background:var(--soft); font-weight:600 }
.pill svg { transition:transform 120ms }
#switcher [aria-expanded=true].pill svg { transform:rotate(180deg); color:var(--accent) }
#switcher .panel {
  background:var(--card); color:var(--ink); border:1px solid var(--line); box-shadow:var(--shadow);
  width:240px; max-width:calc(100vw - 32px); border-radius:10px; padding:6px;
  max-height:calc(100vh - 72px); overflow:auto;
}
#switcher .popup { position:absolute; left:0; top:calc(100% + 6px); z-index:1000 }
.popup .label { color:var(--muted); padding:6px 10px 4px; font-size:11px; font-weight:600; text-transform:uppercase; letter-spacing:.06em }
#switcher .app { width:100%; height:40px; gap:10px; padding:0 10px; border-radius:6px; font-weight:500 }
#switcher .app + .app { margin-top:2px }
#switcher .app:focus-visible,#switcher [aria-selected=true].app { outline:2px solid var(--accent); outline-offset:-2px }
#switcher .app b { margin-left:auto; font-size:16px; color:var(--accent) }
#switcher kbd { font:11px ui-monospace,monospace; border:1px solid var(--muted); border-radius:4px; padding:1px 5px; color:var(--muted) }
.popup .hint { display:flex; justify-content:space-between; margin-top:6px; border-top:1px solid var(--line); padding:8px 10px; font-size:12px; color:var(--muted) }
#switcher dialog.panel { width:480px; margin:max(48px,12vh) auto 0; max-height:80vh; border-radius:16px; padding:0 }
#switcher dialog::backdrop { background:var(--scrim) }
#switcher .search { display:flex; align-items:center; gap:10px; height:48px; padding:0 16px; border-bottom:1px solid var(--line) }
#switcher input { margin:0; padding:0; min-width:0; background:none; border:none; outline:none; font-size:15px }
#switcher input::placeholder { color:var(--muted) }
#switcher [role=listbox] { padding:6px }
#switcher dialog .app { height:44px; gap:12px; padding:0 12px }
#switcher .empty { text-align:center; padding:16px; color:var(--muted) }
#switcher-status, #switcher .live { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%) }
@media(max-width:767px) {
  header { padding-left:12px }
  .popup .hint { display:none }
}
@media(prefers-reduced-motion:reduce) {
  #switcher .pill, #switcher .app, .pill svg { transition:none }
}
`;

export const switcherUI = String.raw`
const switcher = (() => {
  const root = $("#switcher"), mark = root.innerHTML;
  let accountId, state, generation = 0, last = 0, cleanup;
  const icon = key => '<img src="/repo-icons/' + esc(key) + '.svg" width="20" height="20" alt="">';
  function render() {
    cleanup?.();
    cleanup = null;
    root.innerHTML = mark;
    if (!state || state.entitled_apps.length <= 1) return;
    const apps = state.entitled_apps;
    const label = esc(t("switcher_menu_label"));
    const shortcut = /Mac|iPhone|iPad/.test(device?.platform) ? "⌘K" : "Ctrl+K";
    root.innerHTML =
      '<button type="button" class="pill" aria-haspopup="menu" aria-expanded="false" aria-controls="blasto-app-switcher-menu" aria-label="' + esc(t("switcher_aria_label")) + '">' +
      icon("pulse") + '<span>Blasto Pulse</span><svg width="14" height="14" aria-hidden="true"><path d="M3 5l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></button>' +
      '<div class="popup panel" hidden><div class="label">' + label + '</div>' +
      '<div id="blasto-app-switcher-menu" role="menu" aria-label="' + label + '"></div>' +
      '<div class="hint">' + esc(t("switcher_shortcut_hint")) + '<kbd>' + shortcut + '</kbd></div></div>' +
      '<dialog class="panel" role="dialog" aria-modal="true" aria-label="' + label + '">' +
      '<div class="search"><svg width="16" height="16" aria-hidden="true" stroke="currentColor" fill="none"><circle cx="6" cy="6" r="5"/><path d="M10 10l5 5"/></svg>' +
      '<input role="combobox" aria-expanded="true" aria-controls="app-results" aria-autocomplete="list" aria-label="' + esc(t("switcher_search_placeholder")) +
      '" placeholder="' + esc(t("switcher_search_placeholder")) + '"><kbd>' + "Esc" + '</kbd></div>' +
      '<div id="app-results" role="listbox" aria-label="' + label + '"></div><div aria-live="polite"></div></dialog>';
    const trigger = root.querySelector(".pill"), popup = root.querySelector(".popup");
    const menu = popup.querySelector("[role=menu]"), dialog = root.querySelector("dialog");
    const input = dialog.querySelector("input"), list = dialog.querySelector("[role=listbox]");
    const status = dialog.querySelector("[aria-live]");
    let previous, matches, selected;
    function close(restore = true) {
      popup.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      const target = dialog.open ? previous : trigger;
      if (dialog.open) dialog.close();
      if (restore) target?.focus();
    }
    function activate(app, event) {
      if (!app) return;
      close();
      if (app.id === state.current_app) return;
      if (event.ctrlKey || event.metaKey || event.button === 1)
        window.open(app.web_url, "_blank", "noopener,noreferrer");
      else location.assign(app.web_url);
    }
    function rows(container, items) {
      container.innerHTML = items.map(app => {
        const current = app.id === state.current_app;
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
    input.oninput = () => {
      matches = apps.filter(app => app.name.toLowerCase().includes(input.value.trim().toLowerCase()));
      rows(list, matches);
      status.className = matches.length ? "live" : "empty";
      status.textContent = matches.length ? t("switcher_menu_label") + ": " + matches.length : t("switcher_no_results");
      select(0);
    };
    function keydown(event) {
      const key = event.key;
      if ((event.metaKey || event.ctrlKey) && key.toLowerCase() === "k") {
        event.preventDefault();
        if (!dialog.open) {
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
      if (dialog.open) {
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
      if (dialog.open && event.target === dialog) close();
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
      state = null;
      render();
      $("#switcher-status").textContent = t("switcher_error");
    }
  }
  function reset(next) {
    generation++;
    accountId = next?.id;
    state = null;
    render();
    $("#switcher-status").textContent = "";
    if (accountId) refresh(true);
  }
  globalThis.addEventListener?.("focus", () => refresh());
  document.addEventListener?.("visibilitychange", () => { if (!document.hidden) refresh(); });
  globalThis.addEventListener?.("entitlements-changed", () => refresh(true));
  return { reset, render };
})();
`;

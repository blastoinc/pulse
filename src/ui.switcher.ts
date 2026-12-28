// The Blasto UI kit draws the 9-dot menu and the app list in the menu sheet. This module supplies
// the apps, refreshes them and adds the Cmd/Ctrl + K quick jump.
export const quickJumpStyle = String.raw`
#quickJump {
  width:min(480px, calc(100vw - 16px)); max-width:none; max-height:80vh; margin:max(16px, 8vh) auto 0; padding:0; overflow:auto;
  background:var(--blasto-surface-raised); color:var(--blasto-ink); border:1px solid var(--blasto-line);
  border-radius:var(--blasto-radius-lg); box-shadow:var(--blasto-shadow-overlay);
}
#quickJump::backdrop { background:rgba(20,19,24,.55) }
#quickJump .search { display:flex; align-items:center; gap:10px; height:48px; padding:0 16px; border-bottom:1px solid var(--blasto-line) }
#quickJump svg { flex:none; color:var(--blasto-muted) }
#quickJump input { margin:0; padding:0; min-height:0; background:none; border:none; outline:none }
#quickJump kbd { flex:none; font:11px var(--blasto-font-mono); border:1px solid var(--blasto-line-strong); border-radius:4px; padding:1px 5px; color:var(--blasto-muted) }
#quickJump [role=listbox] { padding:6px }
#quickJump [aria-selected=true] { outline:2px solid var(--blasto-focus); outline-offset:-2px }
#quickJump .empty { text-align:center; padding:16px; color:var(--blasto-muted) }
`;

/** Shared by the app and license pages. The menu and quick jump share the same workspace filter. */
export const switcherList = String.raw`(found) =>
        (BlastoUI.workspaceApps(found) ?? (found?.length ? found : BlastoUI.getDefaultApps())).map((app) => {
          const key = "switcher_desc_" + app.id.replace("-", "_");
          return { ...app, description: t(key) };
        })`;

export const switcherUI = String.raw`
const switcher = (() => {
  const listApps = ${switcherList};
  const dialog = $("#quickJump"), input = $("#quickJump input"), list = $("#quickJump [role=listbox]"), count = $("#quickJump [aria-live]");
  let accountId, state = initialSwitcher, generation = 0, last = 0, kit, matches = [], selected = 0;
  const apps = () => listApps(state?.entitled_apps);
  function render() {
    if (dialog.open) dialog.close();
    const opts = { apps: apps(), currentApp: "pulse", lang };
    if (kit) kit.update(opts);
    else kit = BlastoUI.initAppSwitcher(opts);
    input.placeholder = t("switcher_search_placeholder");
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
      // Keep this account's last list, but never one that would hide the switcher.
      if (state?.entitled_apps.length < 2) state = null;
      render();
      $("#switcher-status").textContent = t("switcher_error");
    }
  }
  /** known is a list that the server just sent for this account, so it needs no request. */
  function reset(next, known) {
    generation++;
    accountId = next?.id;
    if (known || !next) state = known ?? null;
    if (known) last = Date.now();
    render();
    $("#switcher-status").textContent = "";
    if (accountId && !known) refresh(true);
  }

  // Quick jump. The browser traps focus in the dialog, closes it on Escape and restores focus.
  function select(index) {
    if (!matches.length) return input.removeAttribute("aria-activedescendant");
    selected = (index + matches.length) % matches.length;
    Array.from(list.children).forEach((row, i) => row.setAttribute("aria-selected", String(i === selected)));
    input.setAttribute("aria-activedescendant", list.children[selected].id);
    list.children[selected].scrollIntoView({ block: "nearest" });
  }
  function search() {
    const query = input.value.trim().toLowerCase();
    matches = apps().filter(app => (app.name + " " + app.description).toLowerCase().includes(query));
    list.innerHTML = matches.map((app, i) =>
      '<div class="blasto-app-item" role="option" id="quickJump-' + esc(app.id) + '" data-index="' + i + '"' +
      (app.id === "pulse" ? ' aria-current="page"' : "") + '><img class="blasto-app-item-icon" src="/repo-icons/' + esc(app.icon_key) +
      '.svg" alt=""><span class="blasto-app-item-copy"><span class="blasto-app-item-name">' + esc(app.name) +
      '</span><span class="blasto-app-item-desc">' + esc(app.description) + "</span></span></div>").join("");
    count.className = matches.length ? "blasto-sr-only" : "empty";
    count.textContent = matches.length ? t("switcher_menu_label") + ": " + matches.length : t("switcher_no_results");
    select(0);
  }
  function jump(app, event) {
    if (!app) return;
    dialog.close();
    if (app.id === "pulse") return;
    if (event.ctrlKey || event.metaKey || event.button === 1) window.open(app.web_url, "_blank", "noopener,noreferrer");
    else location.assign(app.web_url);
  }
  input.oninput = search;
  input.onkeydown = event => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) select(selected + step);
    else if (event.key === "Enter") jump(matches[selected], event);
    else return;
    event.preventDefault();
  };
  list.onmousedown = event => event.preventDefault();
  list.onclick = list.onauxclick = event => {
    const row = event.target.closest("[role=option]");
    if (row && event.button < 2) jump(matches[row.dataset.index], event);
  };
  dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
  document.addEventListener("keydown", event => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k" || !kit || kit.apps.length < 2) return;
    event.preventDefault();
    if (dialog.open) return;
    BlastoUI.closeNavSheet();
    kit.close();
    input.value = "";
    dialog.showModal();
    input.focus();
    search();
  });

  render();
  globalThis.addEventListener?.("focus", () => refresh());
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  globalThis.addEventListener?.("entitlements-changed", () => refresh(true));
  return { reset, render };
})();
`;

// Part of the self-contained Settings page. The browser keeps only the current
// view. Changing accounts or leaving Settings discards the entire panel.
export const memoryStyle = String.raw`
  #memoryPanel { overflow-wrap: anywhere; }
  #memoryPanel :is(.btn, summary) { min-height: 44px; max-width: 100%; }
  #memoryPanel .row { gap: 8px; }
  #memoryPanel .segmented { margin-bottom: 12px; }
  #memoryPanel .fields { align-items: end; }
  #memoryPanel label:has(input[type=checkbox]) {
    display: flex; align-items: center; gap: 6px; margin: 0; min-height: 44px;
  }
  #memoryPanel [role=switch] {
    appearance: none; box-sizing: border-box; margin: 0 4px 0 0; width: 38px; height: 22px;
    border-radius: var(--blasto-radius-pill); padding: 2px; background: var(--blasto-muted); cursor: pointer;
  }
  #memoryPanel [role=switch]::before {
    content: ""; display: block; width: 16px; height: 16px;
    border-radius: 50%; background: var(--blasto-surface);
  }
  #memoryPanel [role=switch]:checked { background: var(--blasto-accent-strong); }
  #memoryPanel [role=switch]:checked::before { transform: translateX(16px); }
  #memoryAdd { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; margin-bottom: 16px; }
  #memoryAdd input { margin: 0; text-overflow: ellipsis; }
  #memoryList { margin-block: 16px; }
  #memoryPanel .memory-row { padding: 10px 0; border-top: 1px solid var(--blasto-line); }
  #memoryPanel .memory-copy { flex: 1 1 260px; min-width: 0; white-space: pre-wrap; }
  #memoryPanel .memory-meta { font-size: 13px; color: var(--blasto-muted); }
  #memoryPanel .memory-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
  #memoryPanel .memory-actions button { padding-inline: 12px; }
  #memoryPanel [data-memory=forget], #memoryPanel [role=status][data-error] { color: var(--blasto-danger-text); }
  #memoryPanel details { margin-bottom: 0; border-top: 1px solid var(--blasto-line); }
  #memoryPanel summary { padding-bottom: 6px; }
  #memoryPeers { margin-top: 12px; }
  #memoryPanel [role=status]:not(:empty) { margin-top: 10px; }
  #memoryDialog {
    width: min(580px, 100% - 24px); max-height: 90dvh; padding: clamp(14px, 4vw, 24px);
    padding-bottom: 0; scroll-padding-bottom: 120px;
    color: var(--blasto-ink); background: var(--blasto-surface-raised); border: 1px solid var(--blasto-line);
    border-radius: var(--blasto-radius-card); box-shadow: var(--blasto-shadow-overlay);
  }
  #memoryDialog::backdrop { background: rgb(0 0 0 / 42%); }
  #memoryDialog .memory-buttons {
    padding-block: 12px; justify-content: flex-end; position: sticky; bottom: 0;
    background: var(--blasto-surface-raised);
  }
  #memoryDialog [data-index], #memoryDrop {
    padding: 12px; margin-bottom: 12px; border: 1px solid var(--blasto-line);
    background: var(--blasto-bg-sunken); border-radius: var(--blasto-radius-md);
  }
  #memoryDrop {
    border: 1px dashed var(--blasto-line-strong); cursor: pointer; position: relative;
    text-align: center; color: var(--blasto-accent-text);
  }
  #memoryDrop:focus-within { outline: 2px solid var(--blasto-focus); }
  #memoryDrop input { inset: 0; width: 100%; height: 100%; opacity: 0; margin: 0; position: absolute; cursor: pointer; }
  #memoryDialog [data-index] textarea { margin-bottom: 8px; }
  #memoryDialog [data-index] label { margin-bottom: 0; }
`;

export const memoryUI = String.raw`
      async function memoryPanel() {
        const panel = $("#memoryPanel"), view = $("#memoryView"), dialog = $("#memoryDialog");
        const base = "context/system";
        const categories = ["background", "interest", "preference", "convention", "project_learning", "goal"];
        const peers = ["core", "vibe", "bots", "command_center"];
        const prefix = "memory.";
        const copy = (name, vars) => t(prefix + name, vars);
        const label = (name, vars) => esc(copy(name, vars));
        const appName = source => {
          const [name, kind] = source.replace("command-center", "command_center").split("-");
          return kind ? copy(kind, { app: copy(name) }) : copy(name);
        };
        const select = (name, title, values, current, display = copy) =>
          "<label>" + label(title) + '<select name="' + name + '">' +
          values.map(value => option(value, display(value), value === current)).join("") + "</select></label>";
        const checkbox = (name, title, checked = false, attrs = "") =>
          '<label><input type="checkbox" name="' + name + '"' + (checked ? " checked" : "") +
          attrs + ">" + label(title) + "</label>";
        const toggle = (name) => checkbox(name, name, state[name], ' role="switch"');
        const button = (action, title = action, variant = "secondary", attrs = "") =>
          '<button type="button" data-memory="' + action + '" class="btn btn-' + variant + '"' + attrs + ">" +
          label(title) + "</button>";
        const submitButton = (title, variant = "primary") =>
          '<button type="submit" class="btn btn-' + variant + '">' + label(title) + "</button>";
        const sections = (entries, row) => categories.map(category => {
          const items = entries.filter(entry => entry.category === category);
          return items.length ? "<h4>" + label(category) + "</h4>" + items.map(row).join("") : "";
        }).join("");
        const target = scope => "<p>" + label(scope === "global" ? "targetGlobal" : "targetUser") + "</p>";
        const company = () => scope === "global";
        const editable = () => !company() || state.can_edit_global;
        const scoped = () => state.entries.filter(entry => entry.scope === scope);
        const active = () => scoped().filter(entry => entry.active);
        const clearTitle = () => company() ? "clearGlobal" : "clear";
        const endpoint = (id, suffix = "") => base + "/" + encodeURIComponent(id) + suffix + "?scope=" + scope;
        const status = (message, error = false) => {
          const out = dialog.open ? dialog.querySelector("[role=status]") : $("#memoryStatus");
          out.textContent = message;
          out.toggleAttribute?.("data-error", error);
          if (error) out.scrollIntoView?.({ block: "nearest" });
        };
        let state, scope = "user", advanced = false, editing, busy = false, draft = "";
        let filters = {}, results = {}, onConfirm;
        // Dialog work and inline writes share one lock. The user sees a live
        // error in the same view with their input intact on a failed request.
        async function run(task, control) {
          if (busy) return;
          busy = true;
          if (control) control.disabled = true;
          status(t("loading"));
          try {
            const message = await task();
            if (!panel.isConnected) return;
            status(message || "");
            if (message) notice(message);
          } catch (error) {
            if (!panel.isConnected) return;
            if (control?.type === "checkbox") control.checked = !control.checked;
            status(error.status === 403 ? copy("readOnly") : errorText(error), true);
          } finally {
            if (control?.isConnected) control.disabled = false;
            busy = false;
          }
        }
        async function refresh() {
          state = await api(base + "?scope=all&include_inactive=true&include_suggested=true");
          if (panel.isConnected !== false) draw();
        }
        const peerStatus = ({ peer, ok, unsupported }) =>
          appName(peer) + " · " + copy(unsupported ? "syncUnsupported" : ok ? "syncOk" : "syncFailed");
        async function save(path, data, method, summary = () => t("saved")) {
          const result = await api(path, data, method);
          if (!panel.isConnected) return;
          if (dialog.open) dialog.close();
          editing = null;
          if (path.endsWith("/learn")) draft = "";
          if (result.scope === "global" || result.scope === "user") {
            if (path.endsWith("/import/commit") && scope !== result.scope) {
              scope = result.scope;
              draft = "";
              filters = {};
            }
            if (result.results) results[scope] = result.results;
          }
          await refresh();
          const sync = result.results || [];
          const details = path.endsWith("/import/commit") ? sync.map(peerStatus) :
            sync.some(row => !row.ok || row.unsupported) ? [copy("syncWarning")] : [];
          return [summary(result), ...details].filter(Boolean).join(" · ");
        }

        function row(entry) {
          const audit = advanced && company() && state.can_edit_global && entry.updated_by ?
            '<div class="memory-meta">' + label("updatedBy", { name: entry.updated_by }) + "</div>" : "";
          if (editing?.id === entry.id) return '<form id="memoryEdit" class="memory-row">' +
            longField(copy("content"), "content", "", editing.content, false, 2) +
            select("category", "category", categories, editing.category) +
            '<div class="row">' + submitButton("save") + button("cancel") + "</div></form>";
          let actions = "";
          if (editable()) {
            if (!entry.active) actions = button("restore");
            else if (entry.status === "suggested") actions = button("approve") + button("discard", "discard", "danger");
            else {
              actions = button("edit", "edit", "ghost") + button("forget", "forget", "ghost");
              if (advanced) actions += button("pin", entry.pinned ? "unpin" : "pin", "secondary",
                ' aria-pressed="' + entry.pinned + '"') + (company() ? checkbox("required", "required", entry.required) : "");
            }
          }
          return '<div class="memory-row row" data-entry="' + esc(entry.id) + '"><div class="memory-copy">' +
            (entry.active ? "" : '<span class="tag">' + label("inactive") + "</span> ") +
            esc(entry.content) + audit + '</div><div class="memory-actions">' + actions + "</div></div>";
        }
        function drawList() {
          const query = (filters.search || "").trim().toLowerCase();
          const saved = scoped().filter(e => e.status === "approved" && (e.active || filters.forgotten));
          const entries = saved.filter(e =>
            (!filters.categoryFilter || e.category === filters.categoryFilter) &&
            (!filters.sourceFilter || e.source_service === filters.sourceFilter) && e.content.toLowerCase().includes(query)
          ).sort((a,b) => Number(b.pinned) - Number(a.pinned) || b.updated_at.localeCompare(a.updated_at));
          $("#memoryList").innerHTML = "<h3>" + label("saved") + "</h3>" +
            (entries.length ? filters.group ? sections(entries, row) : entries.map(row).join("") :
             "<p>" + label(saved.length ? "noMatches" : "empty") + "</p>");
        }
        function exportForm(tabs) {
          return '<form id="memoryExport"><h3>' + label("export") + '</h3><div class="fields">' +
            select("scope", "scope", tabs ? ["user","global","all"] : ["user"], scope) +
            select("format", "format", ["json","markdown"], "json") + '</div><div class="row">' +
            checkbox("include_inactive", "includeForgotten") + submitButton("export", "secondary") + "</div></form>";
        }
        function syncControls() {
          const reports = (results[scope] || []).map(r => "<p>" + esc(peerStatus(r)) + "</p>").join("");
          return "<h3>" + label("syncTitle") + "</h3>" + reports + button("sync") +
            (state.can_edit_global ? '<form id="memoryPeers">' + peers.map(name => {
              const url = name + "_url", token = name + "_token", app = appName(name);
              return '<div class="fields">' + field(copy("peerURL", { app }), url, "", "url", state.peers[url], true) +
                '<label>' + label("peerToken", { app }) + '<input type="password" autocomplete="off" name="' +
                token + '" placeholder="' + (state.peer_auth[name] ? label("tokenSaved") : "") + '"></label></div>' +
                (state.peer_auth[name] ? checkbox("remove_" + name, "removeToken") : "");
            }).join("") + submitButton("savePeers", "secondary") + "</form>" : "");
        }
        function draw() {
          const tabs = state.multi_user || state.entries.some(e => e.scope === "global");
          if (!tabs) scope = "user";
          const saved = active().filter(e => e.status === "approved");
          const suggested = active().filter(e => e.status === "suggested");
          const apps = [...new Set(scoped().map(entry => entry.source_service))].sort();
          const search = '<label>' + label("search") + '<input type="search" id="memorySearch" name="search" value="' +
            esc(filters.search) + '"></label>';
          const owner = company() && state.can_edit_global;
          view.innerHTML = "<p>" + label(tabs ? "teamSubtitle" : "subtitle") + "</p>" +
            (tabs ? '<div role="tablist" class="segmented" aria-label="' + label("title") + '">' +
              ["user","global"].map(name => '<button type="button" role="tab" data-scope="' + name +
                '" id="memoryTab-' + name + '" aria-controls="memoryBody" aria-selected="' + (scope === name) +
                '" tabindex="' + (scope === name ? 0 : -1) + '">' + label(name) + "</button>").join("") +
              '</div><div role="tabpanel" id="memoryBody" aria-labelledby="memoryTab-' + scope + '">' : "<div>") +
            (!company() ? toggle("auto_learn") : !editable() ? "<p>" + label("readOnly") + "</p>" : "") +
            (editable() ? '<form id="memoryAdd"><input name="content" type="text" required maxlength="4000" aria-label="' +
              label("addHint") + '" placeholder="' + label("addHint") + '" value="' + esc(draft) + '">' + submitButton("add") + "</form>" : "") +
            (saved.length > 8 ? search : "") +
            '<div id="memorySimple"></div>' +
            (editable() ? '<div class="row">' + button("import") + button("clear", clearTitle(), "danger") + "</div>" : "") +
            '<details id="memoryAdvanced"' + (advanced ? " open" : "") + '><summary>' + label("advanced") + "</summary>" +
            (saved.length <= 8 ? search : "") +
            '<div class="fields">' + select("categoryFilter", "category", ["", ...categories], filters.categoryFilter,
              c => copy(c || "anyCategory")) + select("sourceFilter", "sourceApp", ["", ...apps], filters.sourceFilter,
              s => s ? appName(s) : copy("anySource")) + '</div><div class="row">' +
            checkbox("group", "group", filters.group) + checkbox("forgotten", "showForgotten", filters.forgotten) + "</div>" +
            (owner ? "<p>" + label("requiredHint") + "</p>" : "") +
            '<div id="memoryManage"></div>' +
            (owner ? "<hr>" + toggle("global_auto_learn") + "<p>" + label("autoHint") + "</p><h3>" +
              label("suggested") + "</h3>" + (suggested.map(row).join("") || "<p>" + label("noSuggestions") + "</p>") : "") +
            "<hr>" + exportForm(tabs) + "<hr>" + syncControls() + "</details></div>";
          const details = $("#memoryAdvanced");
          // Render a single list. Opening Advanced puts the list next to its filters
          // and reveals the extra actions inside the disclosure.
          function placeList() {
            $(advanced ? "#memorySimple" : "#memoryManage").innerHTML = "";
            $(advanced ? "#memoryManage" : "#memorySimple").innerHTML = '<div id="memoryList"></div>';
            drawList();
          }
          placeList();
          details.ontoggle = () => {
            if (advanced === details.open || !details.isConnected) return;
            advanced = details.open;
            if (!advanced) {
              filters = saved.length > 8 ? { search: filters.search } : {};
              for (const field of details.querySelectorAll("[name=categoryFilter], [name=sourceFilter], #memorySearch")) field.value = "";
              for (const field of details.querySelectorAll("[name=group], [name=forgotten]")) field.checked = false;
            }
            placeList();
            details.querySelector("summary").scrollIntoView({ block: "nearest" });
          };
        }

        function showDialog(title, body, action, confirm, danger = false) {
          onConfirm = confirm;
          dialog.innerHTML = '<form id="memoryConfirm"><h2 id="memoryDialogTitle" tabindex="-1">' + label(title) +
            "</h2>" + body + '<div role="status"></div><div class="row memory-buttons">' +
            button("cancel", "cancel", "secondary", danger ? " autofocus" : "") +
            submitButton(action, danger ? "danger-confirm" : "primary") + "</div></form>";
          if (!dialog.open) dialog.showModal();
          else dialog.querySelector("h2").focus();
          dialog.scrollTop = 0;
        }
        dialog.oncancel = event => { if (busy) event.preventDefault(); };
        dialog.onclose = () => {
          if (dialog.open) return; // A new confirmation may already have opened.
          dialog.innerHTML = "";
          onConfirm = null;
        };
        function importDialog(current) {
          const sources = ["auto", "chatgpt", "claude", "cursor", "blasto", "generic"];
          showDialog("importTitle",
            (state.can_edit_global ? select("scope", "target", ["user","global"], current) : target(current)) +
            select("source", "source", sources, "auto") + '<p id="memoryHint">' + label("hint.auto") + "</p>" +
            longField(copy("paste"), "text", "", "", true, 5) +
            '<label id="memoryDrop">' + label("upload") +
            '<input type="file" name="file" accept=".zip,.json,.txt,.md,.cursorrules,.mdc"></label>' +
            '<div class="row" hidden id="memoryFile"><span></span>' + button("removeFile") + "</div>",
            "preview", async form => {
              const { file, text, source } = form.elements;
              const scope = form.elements.scope?.value || current;
              let data = { text: text.value, source: source.value, scope };
              if (file.files.length) {
                data = new FormData(form);
                data.delete("text");
                data.set("scope", scope);
              } else if (!text.value.trim()) {
                throw problem(t("INVALID_IMPORT"));
              }
              const preview = await api(base + "/import/preview", data);
              if (panel.isConnected) reviewDialog(preview);
            });
          const { file, text, source } = dialog.querySelector("form").elements;
          source.onchange = () => $("#memoryHint").textContent = copy("hint." + source.value);
          const selected = $("#memoryFile");
          file.onchange = () => {
            text.disabled = !!file.files.length;
            selected.hidden = !text.disabled;
            selected.querySelector("span").textContent = file.files[0]?.name || "";
          };
          selected.querySelector("button").onclick = () => {
            file.value = "";
            file.onchange();
            file.focus();
          };
          const drop = $("#memoryDrop");
          drop.ondragover = event => event.preventDefault();
          drop.ondrop = event => {
            event.preventDefault();
            if (busy || !event.dataTransfer.files.length) return;
            file.files = event.dataTransfer.files;
            file.onchange();
          };
        }
        function reviewDialog(preview) {
          const { items, counts, scope, preview_id } = preview;
          function card(item) {
            const disabled = item.status === "dropped_secret";
            const status = item.status === "forgotten_before" && scope === "global" ? "forgottenGlobal" : item.status;
            return '<div data-index="' + item.index + '"><div class="row"><label><input type="checkbox" name="selected"' +
              (disabled ? " disabled" : item.selected ? " checked" : "") + ">" + label("select", { number: item.index + 1 }) +
              '</label><span class="tag">' + label(status) + "</span></div>" +
              (item.note === "personal_only" ? "<p>" + label("personalOnly") + "</p>" : "") +
              (disabled ? "" : '<label>' + label("content") + '<textarea rows="2" maxlength="500" name="content">' +
                esc(item.content) + "</textarea></label>" + select("category", "category", categories, item.category)) +
              "</div>";
          }
          showDialog("review", target(scope) +
            "<p>" + label("counts", { total: items.length, new: counts.new, skipped: counts.skipped }) + "</p>" +
            sections(items, card), "importCount", async form => {
              const checked = Array.from(form.querySelectorAll("[name=selected]:checked:enabled"), field => {
                const row = field.closest("[data-index]");
                return { index: Number(row.dataset.index), content: row.querySelector("textarea").value,
                  category: row.querySelector("select").value };
              });
              if (!checked.length) return;
              try {
                return await save(base + "/import/commit", { preview_id, scope, items: checked }, "POST",
                  r => copy("imported", { imported: r.imported_count, merged: r.merged_count, skipped: r.skipped_count }));
              } catch (error) {
                if (error.status !== 404 || !panel.isConnected) throw error;
                importDialog(scope);
                throw problem(copy("expired"));
              }
            });
          const form = dialog.querySelector("form");
          form.onchange = () => {
            const count = form.querySelectorAll("[name=selected]:checked:enabled").length;
            const commit = form.querySelector("[type=submit]");
            commit.disabled = !count;
            commit.textContent = copy(count === 1 ? "importOne" : "importCount", { count });
          };
          form.onchange();
        }

        function selectTab(next) {
          if (scope !== next) {
            scope = next;
            draft = "";
            filters = {};
            editing = null;
            advanced = false;
            status("");
            draw();
          }
          $("#memoryTab-" + scope).focus();
        }
        panel.onkeydown = event => {
          if (busy || !event.target.dataset.scope) return;
          if (["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) {
            event.preventDefault();
            selectTab(event.key === "Home" ? "user" : event.key === "End" ? "global" : company() ? "user" : "global");
          }
        };
        const entryFor = control => scoped().find(e => e.id === control.closest("[data-entry]")?.dataset.entry);
        panel.onclick = event => {
          const b = event.target.closest("button");
          if (!b || busy) return;
          if (b.dataset.scope) return selectTab(b.dataset.scope);
          const action = b.dataset.memory;
          if (!action) return;
          const entry = entryFor(b);
          switch (action) {
            case "edit":
              editing = { ...entry };
              drawList();
              return $("#memoryEdit textarea").focus();
            case "cancel":
              if (dialog.open) return dialog.close();
              editing = null;
              return drawList();
            case "forget":
            case "discard":
              return showDialog(action, "<p>" + label(action === "discard" ? "discardHint" :
                company() ? "forgetGlobal" : "forgetUser") + "</p><div>" + esc(entry.content) + "</div>",
                action, () => save(endpoint(entry.id), undefined, "DELETE",
                  () => action === "forget" ? copy("forgotten") : t("saved")), true);
            case "clear": {
              const count = active().length;
              const hint = (company() ? "clearGlobal" : "clearUser") + (count === 1 ? "OneHint" : "Hint");
              return showDialog(clearTitle(), "<p>" + label(hint, { count }) + "</p>" +
                checkbox("disable_auto_learn", "clearStop"), clearTitle(), form =>
                  save(base + "/clear", { scope, confirm: "CLEAR", disable_auto_learn: form.elements.disable_auto_learn.checked },
                    "POST", r => copy(r.cleared_count === 1 ? "clearedOne" : "cleared", { count: r.cleared_count })), true);
            }
            case "pin":
              return run(() => save(endpoint(entry.id, "/pin"), { pinned: !entry.pinned }), b);
            case "approve":
              return run(() => save(base + "/global/approve", { ids: [entry.id] }), b);
            case "restore":
              return run(() => save(endpoint(entry.id), { active: true }, "PATCH"), b);
            case "sync":
              return run(() => save(base + "/sync", { scope }, "POST",
                r => !r.results.length ? copy("noPeers") : r.results.every(row => row.ok && !row.unsupported) ? copy("syncOk") : ""), b);
            case "import":
              return importDialog(scope);
          }
        };
        panel.oninput = ({ target }) => {
          if (target.form?.id === "memoryAdd") draft = target.value;
          if (target.form?.id === "memoryEdit") editing[target.name] = target.value;
          if (target.id === "memorySearch") {
            filters.search = target.value;
            drawList();
          }
        };
        panel.onchange = ({ target }) => {
          const { name, checked, value } = target;
          if (["group", "forgotten", "categoryFilter", "sourceFilter"].includes(name)) {
            filters[name] = target.type === "checkbox" ? checked : value;
            drawList();
          } else if (name === "required") {
            const entry = entryFor(target);
            run(() => save(endpoint(entry.id), { required: checked }, "PATCH"), target);
          } else if (name === "auto_learn" || name === "global_auto_learn") {
            run(() => save(base + "/settings", { [name]: checked }, "PUT"), target);
          }
        };
        panel.onsubmit = event => {
          event.preventDefault();
          event.stopPropagation();
          const form = event.target, fields = form.elements;
          return run(async () => {
            switch (form.id) {
              case "memoryAdd":
                return save(base + "/learn", { scope, explicit: true, content: fields.content.value.trim() });
              case "memoryEdit":
                return save(endpoint(editing.id), { content: fields.content.value, category: fields.category.value }, "PATCH");
              case "memoryConfirm":
                return onConfirm(form);
              case "memoryPeers": {
                const urls = {}, tokens = {};
                for (const name of peers) {
                  const url = name + "_url", token = name + "_token";
                  if (fields[url].value.trim() !== state.peers[url]) urls[url] = fields[url].value.trim();
                  if (fields["remove_" + name]?.checked) tokens[token] = "";
                  else if (fields[token].value) tokens[token] = fields[token].value;
                }
                return save(base + "/settings", { peers: urls, peer_tokens: tokens }, "PUT");
              }
              case "memoryExport": {
                const format = fields.format.value;
                const data = await api(base + "/export?scope=" + fields.scope.value + "&format=" + format +
                  "&include_inactive=" + fields.include_inactive.checked, undefined, "GET", true);
                const link = document.createElement("a");
                link.href = URL.createObjectURL(data);
                link.download = "blasto-" + fields.scope.value + (format === "json" ? ".json" : ".md");
                link.click();
                setTimeout(() => URL.revokeObjectURL(link.href), 5000);
                return copy("exported");
              }
            }
          }, event.submitter);
        };
        await run(refresh);
      }
`;

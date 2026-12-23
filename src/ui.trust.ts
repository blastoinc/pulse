// Part of the self-contained script served by html().
export const trustUI = String.raw`
      let trustFlags, monitoredBot, health, discovery = 0;
      async function discoverTrust() {
        const account = user, request = ++discovery;
        let result;
        try { result = await api("trust/capabilities"); } catch {}
        if (!user || user !== account || request !== discovery) return;
        const flags = result?.trust_guardrails;
        const visible = flags && (flags.circuit_breakers || flags.kill_switch || flags.hard_caps ||
          (flags.secret_redaction && (flags.dry_run || flags.approvals || flags.audit)));
        trustFlags = visible ? flags : null;
        monitoredBot = result?.bot_id || "";
        renderNav();
      }
      function leaveHealth() {
        if (health?.timer) clearTimeout(health.timer);
        health = null;
      }
      function trustText(key) {
        const name = "trust." + key;
        return Object.hasOwn(catalogs[lang], name) ? t(name) : String(key ?? "");
      }
      const trustLabel = key => esc(trustText(key));
      const trustNumber = value => new Intl.NumberFormat(locales[lang], {
        maximumFractionDigits: 6
      }).format(value);
      const trustData = value => '<div class="helpText">' + esc(JSON.stringify(value,
        (k, v) => typeof v === "string" && /^\d{4}-\d\d-\d\d(?:T\d\d:|$)/.test(v)
          ? dateTime(v) : typeof v === "number" ? trustNumber(v) : v, 2)) + "</div>";
      const trustButton = (name, id, primary = false) =>
        btn(trustText(name), "trust." + name, id, primary);
      const trustCard = (title, body) =>
        "<article><h2>" + trustLabel(title) + "</h2>" + body + "</article>";
      const trustList = (rows, render) => rows.map(render).join("<hr>") ||
        "<p>" + t("trust.empty") + "</p>";
      const stopBot = bot => health.flags.kill_switch && bot
        ? trustButton("stopBot", bot, true) : "";
      const stopKey = stop => JSON.stringify([stop.scope, stop.scope_id]);
      function stopsView({ stops }) {
        return trustList(stops, stop => {
          const scope = stop.scope;
          return "<b>" + trustLabel(scope) + " · " + esc(stop.scope_id) +
            "</b><p>" + esc(dateTime(stop.at)) + " " + esc(stop.reason) + "</p>" +
            (["bot","store","org","user"].includes(scope) ? trustButton("resume", stopKey(stop)) : "");
        });
      }
      function breakersView({ alerts, rules }) {
        return trustList(alerts, a =>
          '<div class="row"><small>' + t("trust.trip") + "</small><b>" +
          esc(a.bot_id) + "</b> · " + esc(a.service) + " · " + trustLabel(a.signal) +
          " · " + dateTime(a.at) + stopBot(a.bot_id) + "</div>"
        ) + "<hr>" + trustList(rules, r =>
          '<div class="row"><b>' + esc(r.bot_id) + "</b>" + esc(r.service) + " · " +
          trustLabel(r.signal) + " · " + t("trust.window", {
            count: trustNumber(r.threshold), seconds: trustNumber(r.window_seconds)
          }) + '<span class="tag">' + trustLabel(r.open ? "open" : "closed") + "</span>" +
          (r.open ? trustButton("reset", r.id) : stopBot(r.bot_id)) + "</div>"
        ) + "<p>" + t("trust.resetHint") + "</p>";
      }
      function capRow(row) {
        const bucket = row.period === "monthly" && /^\d{4}-\d\d$/.test(row.date)
          ? formatLocalized(row.date + "-01T12:00:00Z", locales[lang],
            { year: "numeric", month: "long", timeZone: "UTC" }) : dateTime(row.date);
        return "<b>" + trustLabel(row.metric) + "</b> · " + trustLabel(row.scope) +
          " " + esc(row.bot_id) + " · " + trustLabel(row.period) + " " + esc(bucket) +
          " · " + trustNumber(row.used) + " / " +
          (row.limit == null ? t("trust.unlimited") : trustNumber(row.limit));
      }
      function usageView({ headroom, alerts, frozen }) {
        return (frozen ? '<p role="alert"><b>' + t("trust.frozen") + "</b></p>" : "") +
          alerts.map(a => '<p><span class="tag">' +
            new Intl.NumberFormat(locales[lang], { style: "percent" }).format(a.threshold / 100) +
            "</span> " + capRow(a) + "</p>").join("") +
          trustList(headroom, row => capRow(row) +
            (row.remaining === 0 ? ' <span class="tag">' + t("trust.frozen") + "</span>" : ""));
      }
      function approvalsView({ approvals }) {
        return trustList(approvals.filter(a => a.status === "pending" && a.risk_tier === "high_risk"), a =>
          "<b>" + esc(a.action) + "</b> · " + trustLabel(a.risk_tier) + " · " +
          esc(a.bot_id) + " · " + esc(a.user) + " · " + dateTime(a.created_at) +
          trustData(a.preview) + '<div class="row">' +
          trustButton("approve", a.id) + trustButton("deny", a.id) + "</div>");
      }
      function auditView({ entries }) {
        return trustList(entries, entry =>
          "<b>" + esc(entry.action) + "</b> · " + trustLabel(entry.risk_tier) + " · " +
          trustLabel(entry.decision) + " · " + esc(entry.actor) + " · " + esc(entry.bot_id) +
          " · " + dateTime(entry.at) + "<details><summary>" + t("trust.details") +
          "</summary>" + trustData(entry.inputs) + trustData(entry.outputs) + "</details>" +
          (health.flags.undo && entry.risk_tier === "write_reversible" &&
            entry.undo && Object.keys(entry.undo).length ? trustButton("undo", entry.id) : ""));
      }
      async function healthView(previous) {
        await discoverTrust();
        if (currentTab !== 5 || !user) return;
        const f = trustFlags;
        if (!f) {
          main.innerHTML = "<p>" + t("trust.unavailable") + "</p>";
          return;
        }
        const state = health = {
          flags: f, bot: previous?.bot ?? monitoredBot, q: previous?.q ?? "", revision: 0
        };
        const panel = id => '<section id="trust-' + id + '" aria-live="polite">' + t("loading") + "</section>";
        const botField = field(t("trust.bot"), "bot_id", "", "text", state.bot, true);
        main.innerHTML = "<small>" + t("coreName") + "</small><h1>" + t("trust.health") +
          "</h1><p>" + t("trust.refresh") + "</p>" +
          (f.kill_switch ? trustCard("stops",
            '<form id="trust-stop"><div class="fields"><label>' + t("trust.scope") +
            '<select name="scope">' + ["bot","user","store","org"].map(s =>
              option(s, trustText(s))).join("") + "</select></label>" +
            field(t("trust.target"), "scope_id", "", "text", state.bot, true) +
            "</div>" + submit(t("trust.stop")) + "</form><p>" + t("trust.stopHint") +
            "</p>" + panel("stops")) : "") +
          (f.circuit_breakers ? trustCard("breakers", panel("breakers")) : "") +
          (f.hard_caps ? trustCard("caps", '<form id="trust-usage" class="row">' +
            botField + submit(t("trust.check")) + "</form>" + panel("usage")) : "") +
          (f.approvals && f.secret_redaction ? trustCard("approvals", panel("approvals")) : "") +
          (f.dry_run && f.secret_redaction ? trustCard("dry",
            '<form id="trust-preview"><p>' + t("trust.previewHint") + '</p><div class="fields">' +
            field(t("trust.action"), "action", "model.infer") + botField +
            field(t("trust.task"), "task_id", "", "text", "", true) +
            '</div><label>' + t("trust.payload") +
            '<textarea name="payload" rows="2">{}</textarea></label><label>' + t("trust.usage") +
            '<textarea name="usage" rows="2">{}</textarea></label>' +
            (f.scoped_leases ? '<details><summary>' + t("trust.lease") +
              '</summary><div class="fields">' +
              field(t("trust.store"), "store_id", "", "text", "", true) +
              field(t("trust.org"), "org_id", "", "text", "", true) +
              '<label>' + t("trust.leaseToken") +
              '<input type="password" autocomplete="off" name="lease_token"></label></div></details>' : "") +
            submit(t("trust.dry")) + '</form><section id="decision" aria-live="polite"></section>') : "") +
          (f.audit && f.secret_redaction ? trustCard("audit",
            '<form id="trust-audit" class="row">' + field(t("search"), "q", "", "search", "", true) +
            submit(t("search")) + trustButton("json") + trustButton("csv") + "</form>" + panel("audit")) : "");
        if (f.kill_switch) {
          const scope = $("#trust-stop select"), target = $("#trust-stop input");
          scope.onchange = () => {
            target.disabled = scope.value === "user";
            target.value = scope.value === "bot" ? monitoredBot : "";
          };
        }
        await refreshHealth(true);
      }
      async function refreshHealth(audit = false) {
        const state = health;
        if (!state) return;
        if (state.timer) clearTimeout(state.timer);
        const f = state.flags, revision = ++state.revision;
        async function load(id, path, render) {
          const panel = $("#trust-" + id);
          const active = () => health === state && revision === state.revision;
          try {
            const result = await api("trust/" + path);
            if (!active()) return;
            const markup = render(result);
            if (panel.innerHTML !== markup) panel.innerHTML = markup;
          } catch (e) {
            if (active()) panel.textContent = e.error || t("failed");
          }
        }
        await Promise.all([
          f.kill_switch && load("stops", "kill-switch", stopsView),
          f.circuit_breakers && load("breakers", "breakers", breakersView),
          f.hard_caps && load("usage", "usage" + (state.bot ? "?bot_id=" + encodeURIComponent(state.bot) : ""), usageView),
          f.approvals && f.secret_redaction && load("approvals", "approvals", approvalsView),
          audit && f.audit && f.secret_redaction && load("audit", "audit?q=" + encodeURIComponent(state.q), auditView),
        ]);
        if (health === state && revision === state.revision && typeof setTimeout === "function")
          state.timer = setTimeout(() => refreshHealth().catch(report), 30000);
      }
      async function trustWrite(path, body) {
        const state = health;
        await api("trust/" + path, body);
        if (state === health) {
          notice(t("trust.done"));
          await refreshHealth(true);
        }
      }
      async function trustClick(action, key) {
        if (!health) return;
        if (action === "csv" || action === "json") {
          const state = health;
          const file = await api("trust/audit/export?q=" + encodeURIComponent(state.q) +
            "&format=" + action, undefined, "GET", true);
          if (state !== health) return;
          const a = document.createElement("a");
          a.href = URL.createObjectURL(file);
          a.download = "pulse-audit." + action;
          a.click();
          return setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        }
        if (action === "stopBot") return trustWrite("kill-switch/pause", { scope: "bot", scope_id: key });
        const id = encodeURIComponent(key);
        if (action === "approve" || action === "deny")
          return trustWrite("approvals/" + id + "/" + action, {});
        if (action === "undo") return trustWrite("audit/" + id + "/undo", {});
        const reason = prompt(t("trust.reason"))?.trim();
        if (!reason) return;
        if (action === "reset") return trustWrite("breakers/" + id + "/reset", { reason });
        if (action === "resume") {
          const [scope, scope_id] = JSON.parse(key);
          return trustWrite("kill-switch/resume", { scope, scope_id, reason });
        }
      }
      async function trustSubmit(form, b) {
        if (!health) return;
        if (form.id === "trust-stop") return trustWrite("kill-switch/pause", b);
        if (form.id === "trust-usage") {
          health.bot = b.bot_id.trim();
          return refreshHealth(true);
        }
        if (form.id === "trust-audit") {
          health.q = b.q.trim();
          return refreshHealth(true);
        }
        const panel = $("#decision");
        panel.textContent = "";
        if (form.elements.lease_token) form.elements.lease_token.value = "";
        for (const key of Object.keys(b)) if (!b[key].trim()) delete b[key];
        try {
          for (const key of ["payload","usage"]) b[key] = JSON.parse(b[key] || "{}");
        } catch { return notice(t("Invalid JSON")); }
        let result;
        try {
          result = await api("trust/dry-run", b);
        } catch (e) {
          if (e.code === "cap_exceeded")
            panel.innerHTML = usageView({ headroom: [], alerts: [], ...e });
          throw e;
        }
        panel.innerHTML = "<b>" + trustLabel(result.decision) + " · " + trustLabel(result.risk_tier) +
          "</b>" + (result.code ? "<p>" + trustLabel(result.code) + "</p>" : "") +
          trustData(result.preview) + (result.headroom || []).map(capRow).join("<br>") +
          trustData(result.side_effects);
      }
`;

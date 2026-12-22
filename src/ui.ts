export const html = String.raw`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Blasto Pulse · Opportunity research</title>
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
        <button id="theme" aria-label="Toggle dark mode">◐</button>
      </div>
    </header>
    <main></main>
    <div id="message" role="status"></div>
    <footer>Blasto Inc · Powered by Blasto Core</footer>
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
      const human = (v) => esc(v.replaceAll("_", " "));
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
      const option = (v, t, selected = false) =>
        '<option value="' +
        esc(v) +
        '" ' +
        (selected ? "selected" : "") +
        ">" +
        esc(t) +
        "</option>";
      const check = (name, v, on) =>
        '<label class="choice"><input type="checkbox" name="' +
        name +
        '" value="' +
        esc(v) +
        '" ' +
        (on ? "checked" : "") +
        ">" +
        human(v) +
        "</label>";
      const submit = (t) => '<button class="primary">' + t + "</button>";
      const tabs = [
        "Discover",
        "Opportunities",
        "Worksheets",
        "Settings / Setup",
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
      async function api(path, data, method = data ? "POST" : "GET") {
        const response = await fetch("/api/" + path, {
          method,
          headers: { "Content-Type": "application/json" },
          body: data ? JSON.stringify(data) : undefined,
        });
        const result = await response.json();
        if (!response.ok) {
          if (response.status === 401 && !path.startsWith("auth/"))
            auth("login");
          throw Object.assign(new Error(result.error), result);
        }
        return result;
      }
      function auth(mode) {
        $("nav").innerHTML = "";
        const names = {
          setup: "Create owner account",
          login: "Sign in",
          register: "Create workspace",
          "forgot-password": "Request reset link",
          "reset-password": "Reset password",
        };
        main.innerHTML =
          '<article class="login"><small>Blasto Pulse</small><h1>' +
          names[mode] +
          '</h1><p>Find workflow problems worth solving. Test the evidence and plan a first release.</p><form id="auth" data-mode="' +
          mode +
          '">' +
          (mode === "reset-password"
            ? ""
            : field("Email", "email", "you@company.com", "email")) +
          (mode === "forgot-password"
            ? ""
            : field(
                "Password",
                "password",
                "8 or more characters",
                "password",
              )) +
          submit(names[mode]) +
          '</form><hr><div class="row">' +
          (mode === "login"
            ? btn("Create workspace", "auth", "register") +
              btn("Forgot password?", "auth", "forgot-password")
            : mode === "setup"
              ? ""
              : btn("Sign in", "auth", "login")) +
          "</div></article>";
      }
      function questions(list, w = {}) {
        return list
          .map((s) => {
            const selected = w.selections?.[s.id] ?? s.defaults;
            return (
              '<section id="sec-' +
              s.id +
              '"><fieldset><legend>' +
              esc(s.label) +
              "</legend>" +
              (s.type === "dropdown"
                ? '<select name="' +
                  s.id +
                  '">' +
                  s.options
                    .map((x) => option(x, x, selected.includes(x)))
                    .join("") +
                  "</select>"
                : s.options
                    .map((x) => check(s.id, x, selected.includes(x)))
                    .join("")) +
              "<p>Suggested · " +
              esc(s.defaults.join(", ")) +
              '</p><label>Custom notes<textarea rows="2" name="note-' +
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
      async function page(tab, key) {
        $("nav").innerHTML = tabs
          .map((t, i) => btn(t, "tab", i, tab === i))
          .join("");
        main.innerHTML = "<p>Loading…</p>";
        scrollTo(0, 0);
        if (tab === 0) {
          const { runs } = await api("research/runs");
          main.innerHTML =
            '<small>Problem discovery</small><h1>What slows people down?</h1><p>Start with a recurring task. Explore the friction from several angles.</p><div class="grid"><article><form id="run"><h2>New research run</h2><div class="fields">' +
            field("Industry", "industry", "Healthcare") +
            field("Persona", "persona", "Clinic manager") +
            "</div>" +
            field("Workflow", "workflow", "Coordinating referrals") +
            "<fieldset><legend>Research lenses</legend>" +
            cap.lenses.map((l) => check("lenses", l, true)).join("") +
            '</fieldset><label>Blasto Core model<select name="model">' +
            cap.models.map((x) => option(x, x)).join("") +
            "</select></label><hr><h2>Clarifying questions</h2>" +
            questions(cap.prompts) +
            submit("Run research →") +
            "</form></article><div><aside><small>Research history</small><h2>Recent runs</h2>" +
            (runs
              .slice(0, 8)
              .map(
                (r) =>
                  "<hr><b>" +
                  esc(r.workflow) +
                  "</b><p>" +
                  esc(r.industry) +
                  " · " +
                  r.source +
                  " · " +
                  r.opportunity_ids.length +
                  " ideas</p>" +
                  btn("Review", "review", r.id),
              )
              .join("") || "<p>Your first research run will appear here.</p>") +
            "</aside><aside><h2>Reading a Pulse Score</h2><p>Severity carries 30%, frequency and willingness to pay 20% each, market gap and feasibility 15% each. Verify hypotheses with customers before building.</p></aside></div></div>";
          return;
        }
        opps = (await api("opportunities")).opportunities;
        if (tab === 1) {
          main.innerHTML =
            '<small>Ranked by Pulse Score</small><h1>Opportunities</h1><div class="fields">' +
            field(
              "Search",
              "search",
              "Title, customer or tag",
              "search",
              "",
              true,
            ) +
            '<label>Minimum score<select id="min">' +
            [0, 60, 75, 85, 90].map((x) => option(x, x)).join("") +
            '</select></label><label>Research<select id="source">' +
            option("", "All runs") +
            (await api("research/runs")).runs
              .map((r) => option(r.id, r.workflow, key === r.id))
              .join("") +
            '</select></label></div><div id="cards"></div>';
          main.oninput = cards;
          cards();
          return;
        }
        main.oninput = null;
        if (tab === 2) {
          sheets = (await api("worksheets")).worksheets;
          const w = sheets.find((x) => x.id === key) ?? sheets[0];
          main.innerHTML =
            "<small>Project planning</small><h1>Worksheets</h1>" +
            (w
              ? '<div class="grid"><article><label>Opportunity<select id="sheet">' +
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
                submit("Save decisions") +
                "</form></article><aside><h2>" +
                w.completion_pct +
                '% complete</h2><progress max="100" value="' +
                w.completion_pct +
                '"></progress><p>Save to confirm the suggested choices.</p>' +
                w.sections
                  .map(
                    (s) =>
                      '<p><a href="#sec-' +
                      s.id +
                      '">' +
                      esc(s.label) +
                      "</a></p>",
                  )
                  .join("") +
                '<a class="button" href="/api/worksheets/' +
                w.id +
                '/export">Export Markdown</a></aside></div>'
              : "<article>Open an opportunity to start a worksheet. " +
                btn("Opportunities", "tab", 1) +
                "</article>");
          if (w)
            $("#sheet").onchange = (e) => page(2, e.target.value).catch(report);
          return;
        }
        const { settings: s } = await api("settings"),
          { license, checklist } = await api("setup/walkthrough");
        const recovery = user.role === "owner" ? await recoveryCard() : "";
        const labels = {
          owner: "Owner account",
          core: "Blasto Core",
          vibe: "Blasto Vibe",
          email: "Cloudflare Email",
          license: "License",
        };
        main.innerHTML =
          "<small>" +
          esc(user.email) +
          '</small><h1>Settings / Setup</h1>' + recovery + '<div class="grid"><div><article><h2>Connections</h2><form id="settings">' +
          field(
            "Blasto Core URL",
            "core_url",
            "Offline research",
            "url",
            s.core_url,
            true,
          ) +
          field(
            "Blasto Vibe URL",
            "vibe_url",
            "Download brief",
            "url",
            s.vibe_url,
            true,
          ) +
          check(
            "notify",
            "Email me when research is ready",
            s.email_notifications,
          ) +
          "<p>Without Cloudflare Email, notices stay in memory.</p>" +
          submit("Save settings") +
          "</form></article><article><h2>Project sharing</h2>" +
          opps
            .map((o) =>
              o.workspace_id === user.workspace_id
                ? "<p>" + btn(o.title, "shares", o.id) + "</p>"
                : "<p>Shared with you · " + esc(o.title) + "</p>",
            )
            .join("") +
          '<div id="sharing"></div></article></div><aside><h2>Setup walkthrough</h2>' +
          Object.entries(checklist)
            .map(([k, v]) => "<p>" + (v ? "✓ " : "○ ") + labels[k] + "</p>")
            .join("") +
          "<hr><b>License · " +
          esc(license.status) +
          "</b><p>" +
          esc(license.expires_at) +
          "</p>" +
          btn("Sign out", "logout") +
          "</aside></div>";
      }
      async function recoveryCard() {
        const status = await api("migrations/status");
        const { snapshots } = await api("recovery/snapshots");
        const watch = status.watchdog;
        return '<article><small>' + (status.safe_mode ? "Safe mode · Writes paused" : human(status.recovery_status)) +
          '</small><h2>System Health &amp; Recovery</h2><div class="row"><b>Schema v' +
          status.schema_version + '</b><span>Migrations · ' + human(status.migration_status) +
          '</span><span>Watchdog · ' + watch.crashes + '/' + watch.threshold + ' crashes in 5 min</span></div>' +
          (snapshots.length ? '<p><label>Snapshots (' + snapshots.length + ')<select id="snapshot">' +
            snapshots.map(s => '<option value="' + esc(s.id) + '"' + (s.is_last_known_good ? ' selected' : '') +
              '>' + (s.is_last_known_good ? 'Last known good · ' : '') + esc(s.label) + (s.schema_only ? ' (schema only)' : '') + ' · v' +
              s.schema_version + ' · ' + esc(new Date(s.created_at).toLocaleString()) + '</option>').join('') +
            '</select></label></p>' : '<p>No snapshots available</p>') +
          '<div class="row">' + (status.safe_mode ? '' : btn("Create Snapshot","snapshot","",true)) +
          btn("Run Migrations","migrate") + (snapshots.length ? btn("Rollback","rollback") : '') +
          '</div><p>Rollback affects all workspaces. Changes since the selected snapshot will be lost.</p></article>';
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
                  .map((t) => '<span class="tag">' + esc(t) + "</span>")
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
                "</div><details><summary>Evidence & MVP</summary>" +
                [...o.evidence, ...o.mvp_scope]
                  .map((x) => "<p>" + esc(x) + "</p>")
                  .join("") +
                "</details>" +
                (o.stress_test
                  ? "<aside><h2>Devil’s Advocate</h2>" +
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
                '<div class="row">' +
                btn("Devil’s Advocate", "stress", o.id) +
                btn("Worksheet", "worksheet", o.id) +
                (o.workspace_id === user.workspace_id
                  ? btn("Send to Vibe", "send", o.id, true)
                  : "") +
                "</div></article>",
            )
            .join("") ||
          "<article>No matching opportunities. " +
            btn("Discover", "tab", 0) +
            "</article>";
      }
      async function sharing(k) {
        const { shares } = await api("projects/" + k + "/shares");
        $("#sharing").innerHTML =
          "<hr><h3>" +
          esc(opps.find((o) => o.id === k).title) +
          "</h3>" +
          shares
            .map((s) => "<p>" + esc(s.email) + " · " + s.role + "</p>")
            .join("") +
          '<form id="share" data-key="' +
          k +
          '">' +
          field("Existing account", "email", "", "email") +
          '<label>Access<select name="role"><option>viewer</option><option>editor</option></select></label>' +
          submit("Share project") +
          "</form>";
      }
      function report(e) {
        notice(e.message);
      }
      async function click({ action, key: k }) {
        if (action === "tab") return page(Number(k));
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
          return notice({snapshot:"Snapshot created",migrate:"Migrations complete",rollback:"Snapshot restored"}[action]);
        }
        if (action === "logout") {
          await api("auth/logout", {});
          return auth("login");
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
            (
              existing ??
              (await api("worksheets", { opportunity_id: k })).worksheet
            ).id,
          );
        }
        if (action === "send") {
          const { sent, bundle } = await api(
            "opportunities/" + k + "/send-to-vibe",
            {},
          );
          if (sent) return notice("Sent to Blasto Vibe");
          const a = document.createElement("a");
          a.href = URL.createObjectURL(
            new Blob([JSON.stringify(bundle, null, 2)], {
              type: "application/json",
            }),
          );
          a.download = "blasto-vibe.json";
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 5000);
          notice("Brief downloaded for Blasto Vibe");
        }
      }
      async function save(form) {
        const data = new FormData(form),
          b = Object.fromEntries(data),
          k = form.dataset.key;
        if (form.id === "auth") {
          const mode = form.dataset.mode,
            result = await api("auth/" + mode, { ...b, token: reset });
          if (!result.user) {
            notice(
              mode === "forgot-password"
                ? "If registered, check your email."
                : "Password changed",
            );
            return auth("login");
          }
          user = result.user;
          return page(0);
        }
        if (form.id === "run") {
          notice("Researching…");
          const { run } = await api("research/runs", {
            industry: b.industry,
            persona: b.persona,
            workflow: b.workflow,
            model: b.model,
            lenses: data.getAll("lenses"),
            ...answers(data, cap.prompts),
          });
          notice(
            run.source === "offline"
              ? "Offline hypotheses ready"
              : "Blasto Core research ready",
          );
          return page(1, run.id);
        }
        if (form.id === "settings") {
          await api(
            "settings",
            {
              core_url: b.core_url,
              vibe_url: b.vibe_url,
              email_notifications: data.has("notify"),
            },
            "PATCH",
          );
          notice("Saved");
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
          return auth(e.setup_required ? "setup" : "login");
        }
        await page(0);
      }
      init().catch(report);
    </script>
  </body>
</html>
`;

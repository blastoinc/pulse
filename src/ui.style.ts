// Module styles for the page served by html(). They follow the vendored Blasto UI kit, which owns
// the tokens, buttons, toasts, status strips and the nav sheet.
/** Header and menu sheet styles that the app and license pages share. The kit sets the layout. */
export const headerStyle = String.raw`
      #menu { font-size: 20px; }
      #logout { max-width: 46vw; }
      #logoutError {
        position: absolute; top: 100%; right: 12px; width: min(420px, 100% - 24px);
        background: var(--blasto-surface-raised); box-shadow: var(--blasto-shadow-overlay);
      }
      .sheet-head { display: flex; align-items: center; justify-content: space-between; font-weight: 600; }
`;

export const style = String.raw`
      body { margin: 0; }
      a { color: var(--blasto-accent-text); }
      input,
      textarea,
      select {
        border: 1px solid var(--blasto-line-strong);
        background: var(--blasto-surface);
        color: inherit;
        padding: 10px 12px;
        font: inherit;
        font-weight: 400;
        min-height: var(--blasto-control-h);
        accent-color: var(--blasto-accent);
      }
      input[type="checkbox"] { min-height: 0; flex: none; }
      input:not([type="checkbox"]),
      select,
      textarea {
        display: block;
        width: 100%;
        margin-top: 6px;
      }
      textarea {
        resize: vertical;
      }
      .wrap,
      main {
        max-width: 1120px;
        margin: auto;
        padding: 0 max(24px, env(safe-area-inset-right, 0px)) 0 max(24px, env(safe-area-inset-left, 0px));
      }
      main {
        padding-block: 32px;
      }
      .row {
        display: flex;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
      }
      summary {
        cursor: pointer;
        font-weight: 600;
        color: var(--blasto-accent-text);
        padding: 12px 0;
      }
      h1,
      h2,
      h3,
      p {
        margin: 0 0 14px;
      }
      h1 {
        font: 700 var(--blasto-text-page-title)/var(--blasto-leading-tight) var(--blasto-font-display);
        letter-spacing: -0.025em;
      }
      h2 {
        font: 600 var(--blasto-text-card-title)/var(--blasto-leading-tight) var(--blasto-font-heading);
      }
      main small {
        color: var(--blasto-muted);
        font: 600 var(--blasto-text-eyebrow)/1.4 var(--blasto-font-body);
        letter-spacing: var(--blasto-tracking-eyebrow);
        text-transform: uppercase;
      }
      main .theme-segmented small {
        font-weight: 400;
        letter-spacing: 0;
        text-transform: none;
      }
      p {
        color: var(--blasto-muted);
      }
      .card {
        margin: 16px 0;
      }
      .grid {
        display: grid;
        grid-template-columns: minmax(0, 1.75fr) minmax(0, 1fr);
        gap: 0 20px;
      }
      label {
        display: block;
        font-size: 14px;
        font-weight: 550;
        margin-bottom: 14px;
      }
      .choice,
      .tag {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        max-width: 100%;
        border: 1px solid var(--blasto-line);
        border-radius: var(--blasto-radius-pill);
        padding: 6px 12px;
        margin: 4px 5px 5px 0;
        background: var(--blasto-bg-sunken);
      }
      .tag {
        color: var(--blasto-module-accent-text);
        background: var(--blasto-module-soft);
        border-color: var(--blasto-module-border);
        font-size: 12px;
        font-weight: 600;
        padding: 3px 10px;
      }
      .choice {
        min-height: 44px;
      }
      .choice:has(:checked) {
        background: var(--blasto-accent-soft);
        border-color: var(--blasto-accent);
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
        border-top: 1px solid var(--blasto-line);
        margin: 22px 0;
      }
      main:has(> .blasto-signin) { padding: 0; }
      .blasto-signin-card > .login-alert { margin: 0; }
      .blasto-signin-card form .btn { width: 100%; }
      .blasto-signin-links > .btn { padding-inline: 0; }
      .blasto-signin-card form > :last-child { margin-bottom: 0; }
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
        scroll-margin: calc(var(--blasto-topbar-h) + 16px);
      }
      .login-alert svg {
        flex: none;
        width: 28px;
        height: 28px;
        color: #fff;
      }
      .login-alert strong {
        display: block;
        font-size: 18px;
        font-weight: 750;
        color: #fff;
      }
      .login-alert {
        border-color: light-dark(#7f1d1d, #fecaca);
      }
      main progress {
        width: 100%;
        height: 8px;
        appearance: none;
        border: 0;
        border-radius: var(--blasto-radius-pill);
        background: var(--blasto-line);
        overflow: hidden;
      }
      main progress::-webkit-progress-bar { background: var(--blasto-line); }
      main progress::-webkit-progress-value { background: var(--blasto-module-accent); }
      main progress::-moz-progress-bar { background: var(--blasto-module-accent); }
      .status-strip progress {
        width: auto;
        appearance: auto;
        accent-color: var(--blasto-module-accent);
      }
      main .status-strip { margin-bottom: 14px; }
      .score {
        margin-left: auto;
        font: 700 34px/1.1 var(--blasto-font-display);
        color: var(--blasto-module-accent-text);
      }
      details {
        margin: 14px 0;
      }
      .cf-turnstile {
        margin: 12px 0;
      }
      section {
        scroll-margin-top: calc(var(--blasto-topbar-h) + 16px);
      }
      footer {
        text-align: center;
        padding: 20px max(16px, env(safe-area-inset-right, 0px)) calc(20px + env(safe-area-inset-bottom, 0px)) max(16px, env(safe-area-inset-left, 0px));
        color: var(--blasto-muted);
      }
      .form-actions { margin-top: 14px; }
      .form-actions .form-status { min-height: 24px; }
      .action-group { margin-top: 12px; }
      .action-group + *, form + *, .row + p { margin-top: 14px; }
      .status-strip:empty { display: none; }
      form.row > label { flex: 1 1 200px; }
      #helpPanel { max-width: 790px; margin: auto; }
      #helpPanel summary { font-size: 18px; }
      #helpPanel summary p { font-size: 14px; font-weight: 400; margin-bottom: 0; }
      .helpText { margin-top: 12px; }
      .helpText.plain { white-space: pre-wrap; }
      .markdown, .helpText.markdown { white-space: normal; }
      .markdown > :first-child, .helpText.markdown > :first-child { margin-top: 0; }
      .markdown > :last-child, .helpText.markdown > :last-child { margin-bottom: 0; }
      .markdown h1, .markdown h2, .markdown h3, .markdown h4, .markdown h5, .markdown h6,
      .helpText h1, .helpText h2, .helpText h3, .helpText h4, .helpText h5, .helpText h6 {
        margin: 0.7em 0 0.35em; line-height: 1.3;
      }
      .markdown h1, .helpText h1 { font-size: 1.35rem; }
      .markdown h2, .helpText h2 { font-size: 1.2rem; }
      .markdown h3, .helpText h3 { font-size: 1.08rem; }
      .markdown p, .helpText p, .markdown ul, .markdown ol, .helpText ul, .helpText ol,
      .markdown blockquote, .helpText blockquote, .markdown pre, .helpText pre,
      .markdown table, .helpText table { margin: 0.55em 0; }
      .markdown ul, .markdown ol, .helpText ul, .helpText ol { padding-left: 1.4em; }
      .markdown blockquote, .helpText blockquote {
        padding: 0 0 0 12px; border-left: 3px solid var(--blasto-line-strong); color: var(--blasto-muted);
      }
      .markdown code, .helpText code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.92em; }
      .markdown pre, .helpText pre {
        overflow-x: auto; padding: 10px 12px; border: 1px solid var(--blasto-line);
        background: var(--blasto-surface-raised);
      }
      .markdown pre code, .helpText pre code { font-size: 0.88em; }
      .markdown table, .helpText table { border-collapse: collapse; width: 100%; display: block; overflow-x: auto; }
      .markdown th, .markdown td, .helpText th, .helpText td {
        border: 1px solid var(--blasto-line); padding: 6px 8px; text-align: left;
      }
      #chat { max-height: 46vh; overflow-y: auto; }
      #chat article:nth-child(odd) { margin-left: 10%; }
      .sources { gap: 6px; }

      /* Header, page navigation and the menu sheet */
${headerStyle}
      #language { width: auto; margin: 0; min-height: 36px; padding: 0 8px; }
      #theme { margin: 0; font-size: 18px; }
      nav.wrap { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px; }
      nav.wrap:not(:empty) { padding-block: 10px; }
      nav .nav-item { width: auto; min-height: 40px; font-size: 14px; }
      nav.wrap .nav-item[aria-current] { box-shadow: inset 0 -2px 0 var(--blasto-module-accent-text); }
      #appearance {
        position: fixed;
        inset: calc(var(--blasto-topbar-h) + 6px) 16px auto auto;
        max-width: calc(100vw - 32px);
        margin: 0;
        padding: 16px;
        background: var(--blasto-surface-raised);
        color: var(--blasto-ink);
        border: 1px solid var(--blasto-line);
        border-radius: var(--blasto-radius-card);
        box-shadow: var(--blasto-shadow-overlay);
      }
      @supports not selector(:popover-open) { #appearance, #theme { display: none; } }
      #appearance .eyebrow, .sheet-section > .eyebrow { display: block; margin-bottom: 8px; }
      .sheet-section { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--blasto-line); }
      .sheet-section:empty { display: none; }
      /* The kit already draws a line under the app list. */
      [data-blasto-app-list] + .sheet-section { margin-top: 0; padding-top: 0; border-top: 0; }
      .sheet-section .theme-segmented { display: flex; margin-bottom: 14px; }

      @media (max-width: 1023px) {
        .grid { display: block; }
      }
      @media (max-width: 767px) {
        .blasto-topbar-actions, nav.wrap, #appearance { display: none; }
        .wrap,
        main {
          padding-inline: max(14px, env(safe-area-inset-left, 0px)) max(14px, env(safe-area-inset-right, 0px));
        }
        main { padding-block: 20px; }
      }
      @media (max-width: 639px) {
        .theme-segmented { width: 100%; }
        .theme-segmented > button { padding-inline: 6px; }
        #chat article:nth-child(odd) { margin-left: 0; }
        form.row { display: block; }
      }
      @media (min-width: 1024px) {
        h1 { font-size: var(--blasto-text-page-title-desktop); }
        h2 { font-size: var(--blasto-text-section-title); }
      }
      /* Repeated after "font: inherit" above. Smaller text makes iOS Safari zoom on focus. */
      @media (max-width: 767px), (pointer: coarse) {
        input, select, textarea { font-size: var(--blasto-text-input-mobile); }
      }
`;

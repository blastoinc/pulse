import { invoke } from "./blasto-runtime.ts";
import type { Config, Session } from "./types.ts";
import icons from "./icons.json" with { type: "json" };

const apps = [
  ["command-center", "Command Center", "COMMAND_CENTER_URL", "blasto-command-center://", "command"],
  ["core", "Blasto Core", "CORE_URL", null, "core"],
  ["vibe", "Blasto Vibe", "VIBE_URL", "blasto-vibe://", "vibe"],
  ["pulse", "Blasto Pulse", "PULSE_URL", "blasto-pulse://", "pulse"],
  ["bots", "Blasto Bots", "BOTS_URL", "blasto-bots://", "bots"],
  ["admin", "Blasto Admin", "ADMIN_PUBLIC_URL", null, "admin"],
] as const;

export function appIcon(path: string) {
  const app = apps.find(([id]) => path === "/repo-icons/" + id + ".svg");
  if (!app) return new Response(null, { status: 404 });
  return new Response(icons[app[0]], { headers: {
    "Content-Type": "image/svg+xml", "X-Content-Type-Options": "nosniff",
    "Cache-Control": "public, max-age=86400",
  } });
}

function origin(value: unknown, local: boolean) {
  if (typeof value !== "string" ||
      !/^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::\d+)?\/?$/i.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol === "http:" &&
        !(local && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(value))) return;
    const host = url.hostname;
    if (host.length > 253 || url.port === "0" ||
        (!host.startsWith("[") && invoke("hostname", host) !== "true") ||
        /(?:^|\.)(?:invalid|example\.(?:com|org|net))$/.test(host) ||
        /(?:^|\.)(?:placeholder|change-?me|replace-?me|your-?domain|your-?host)(?:\.|$)/.test(host) ||
        /^(?:example|0\.0\.0\.0|\[::\])$/.test(host)) return;
    return url.origin;
  } catch { return; }
}

function requestHost(requestUrl?: string) {
  if (!requestUrl) return;
  try { return new URL(requestUrl).hostname; } catch { return; }
}

function siblingOrigin(host: string | undefined, subdomain: string) {
  if (!host) return;
  const env = invoke("sibling", host);
  if (env) return "https://" + subdomain + env;
}

export function appSwitcher(env: Config, _session: Session | undefined, sso: boolean, requestUrl?: string) {
  const manifest = env.verifiedManifest?.();
  const local = env.BLASTO_LOCAL_MODE === "true";
  const host = requestHost(requestUrl);
  const visible: string[] = JSON.parse(invoke("switcher"));
  const entitled_apps = [];
  for (const id of visible) {
    const app = apps.find(([key]) => key === id);
    if (!app) continue;
    const [, name, setting, uri_scheme, subdomain] = app;
    const configured = env[setting] || (id === "core" ? env.CORE_SSO_URL : undefined);
    const web_url = origin(manifest?.instance_urls?.[id], local) ||
      origin(configured, local) ||
      origin(siblingOrigin(host, subdomain), local);
    if (web_url) entitled_apps.push({ id, name, icon_key: id, web_url, uri_scheme, sso_handoff: sso });
  }
  // FNV-1a over public, ordered fields only.
  const current_app = "pulse";
  let revision = 2166136261;
  for (const c of JSON.stringify({ current_app, entitled_apps }))
    revision = Math.imul(revision ^ c.charCodeAt(0), 16777619) >>> 0;
  return { current_app, revision, entitled_apps };
}

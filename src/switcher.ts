import type { Config, Session } from "./types.ts";
import icons from "./icons.json" with { type: "json" };

const adminPermissions = new Set(["admin:read", "admin:operate", "admin:admin"]);

const apps = [
  ["command-center", "Command Center", "COMMAND_CENTER_URL", "blasto-command-center://"],
  ["core", "Blasto Core", "CORE_URL", null],
  ["vibe", "Blasto Vibe", "VIBE_URL", "blasto-vibe://"],
  ["pulse", "Blasto Pulse", "PULSE_URL", "blasto-pulse://"],
  ["bots", "Blasto Bots", "BOTS_URL", "blasto-bots://"],
  ["admin", "Blasto Admin", "ADMIN_PUBLIC_URL", null],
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
        (!host.startsWith("[") && host.split(".").some(label =>
          !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) ||
        /(?:^|\.)(?:invalid|example\.(?:com|org|net))$/.test(host) ||
        /(?:^|\.)(?:placeholder|change-?me|replace-?me|your-?domain|your-?host)(?:\.|$)/.test(host) ||
        /^(?:example|0\.0\.0\.0|\[::\])$/.test(host)) return;
    return url.origin;
  } catch { return; }
}

export function appSwitcher(env: Config, session: Session, sso: boolean) {
  const manifest = env.verifiedManifest?.();
  const active = manifest?.access === "active" && ["active", "grace"].includes(manifest.state) &&
    (!session.tenant_id || session.tenant_id === manifest.tenant_id);
  const scopes = session.product_scopes;
  const entitled_apps = [];
  if (active) {
    const products = manifest.entitlements.products;
    for (const [id, name, setting, uri_scheme] of apps) {
      if (id === "admin") {
        if (!sso || !session.core_sid || !session.permissions?.some(p => adminPermissions.has(p))) continue;
      } else if (!(products.includes("*") || products.includes(id)) ||
          (scopes && !scopes.includes("*") && !scopes.includes(id))) continue;
      const configured = env[setting] || (id === "core" ? env.CORE_SSO_URL : undefined);
      const web_url = origin(manifest.instance_urls?.[id] ?? configured, env.BLASTO_LOCAL_MODE === "true");
      if (web_url) entitled_apps.push({ id, name, icon_key: id, web_url, uri_scheme, sso_handoff: sso });
    }
  }
  // FNV-1a over public, ordered fields only.
  const current_app = "pulse";
  let revision = 2166136261;
  for (const c of JSON.stringify({ current_app, entitled_apps }))
    revision = Math.imul(revision ^ c.charCodeAt(0), 16777619) >>> 0;
  return { current_app, revision, entitled_apps };
}

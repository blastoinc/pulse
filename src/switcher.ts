import {
  ask, bool, list, mapOf, nullable, num, object, oneOf, pack, str, urlFacts,
} from "./blasto-runtime.ts";
import type { Config, Session, User } from "./types.ts";
import icons from "./icons.json" with { type: "json" };

// The rules in blasto/switcher.blasto choose the apps, their order and their addresses.
const appId = oneOf("command-center", "core", "vibe", "pulse", "bots", "admin");
const written = list(str);
const addresses = object({
  "command-center": written, core: written, vibe: written, pulse: written, bots: written, admin: written,
});
const view = object({
  current_app: oneOf("pulse"), revision: num,
  entitled_apps: list(object({
    id: appId, name: str, icon_key: appId, web_url: str, uri_scheme: nullable(str), sso_handoff: bool,
  })),
});

export function appIcon(path: string) {
  const { id, headers } = ask("switcher.icon", { path },
    object({ id: oneOf("", "command-center", "core", "vibe", "pulse", "bots", "admin"), headers: mapOf(str) }));
  return id ? new Response(icons[id], { headers }) : new Response(null, { status: 404 });
}

/** The apps for a signed-in viewer. Without one the list is empty, and the page shows its default apps. */
export function appSwitcher(env: Config, viewer: Session | User | undefined, sso: boolean, requestUrl?: string) {
  const { COMMAND_CENTER_URL, CORE_URL, CORE_SSO_URL, VIBE_URL, PULSE_URL, BOTS_URL, ADMIN_PUBLIC_URL } = env;
  const manifest = env.verifiedManifest?.();
  const found = ask("switcher.addresses", {
    signed: pack(manifest?.instance_urls), url: urlFacts(requestUrl),
    env: pack({ COMMAND_CENTER_URL, CORE_URL, CORE_SSO_URL, VIBE_URL, PULSE_URL, BOTS_URL, ADMIN_PUBLIC_URL }),
  }, addresses);
  const urls = Object.fromEntries(Object.entries(found).map(([id, all]) =>
    [id, all.map(url => ({ ...urlFacts(url), ...pack({ written: url }) }))]));
  return ask("switcher.view", {
    sso, viewer: !!viewer, urls: pack(urls), local: env.BLASTO_LOCAL_MODE, signed: !!manifest, products: manifest?.entitlements?.products,
  }, view);
}
